import { onIdTokenChanged, signOut, type User } from "firebase/auth";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { messageErreur, ROLES_PERSONNEL } from "./commun";
import { appeler, auth } from "./firebase";

interface Session {
  chargement: boolean;
  utilisateur: User | null;
  role: string;
  pays: string;
  /** Message affiché sur la page de connexion quand l'accès est refusé. */
  refus: string;
}

const VIDE: Session = { chargement: false, utilisateur: null, role: "", pays: "", refus: "" };
const Contexte = createContext<Session>({ ...VIDE, chargement: true });

export function FournisseurSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ ...VIDE, chargement: true });

  useEffect(
    () =>
      onIdTokenChanged(auth, async (utilisateur) => {
        if (!utilisateur) {
          setSession((s) => ({ ...VIDE, refus: s.refus }));
          return;
        }
        // Une session révoquée (suspension, changement de rôle) échoue ici : retour à la connexion.
        const jeton = await utilisateur.getIdTokenResult().catch(() => null);
        if (!jeton) {
          setSession(VIDE);
          await signOut(auth).catch(() => undefined);
          return;
        }

        const role = String(jeton.claims.role ?? "");
        if (!role) {
          // Première connexion : le serveur applique l'invitation du super administrateur, ou refuse.
          try {
            await appeler("initialiserProfil", { personnel: true });
            await utilisateur.getIdToken(true); // relance ce même écouteur, avec le rôle
          } catch (e) {
            const code = (e as { code?: string }).code;
            // Adresse jamais invitée : le compte vide créé par cette connexion est retiré.
            if (code === "functions/permission-denied") await utilisateur.delete().catch(() => undefined);
            setSession({ ...VIDE, refus: messageErreur(e) });
            await signOut(auth).catch(() => undefined);
          }
          return;
        }

        if (!ROLES_PERSONNEL.includes(role)) {
          setSession({ ...VIDE, refus: "Ce compte n'a pas accès à FBO+ Admin." });
          await signOut(auth);
          return;
        }
        setSession({ chargement: false, utilisateur, role, pays: String(jeton.claims.pays ?? ""), refus: "" });
      }),
    [],
  );

  return <Contexte.Provider value={session}>{children}</Contexte.Provider>;
}

/** Poste laissé ouvert : l'administration se déconnecte seule après une heure sans activité. */
const INACTIVITE_MS = 60 * 60 * 1000;
const CLE_ACTIVITE = "derniere-activite";

export function useDeconnexionInactivite() {
  const { chargement, utilisateur } = useContext(Contexte);
  const connecte = !!utilisateur;
  useEffect(() => {
    if (chargement) return;
    if (!connecte) {
      localStorage.removeItem(CLE_ACTIVITE);
      return;
    }
    // Partagé entre les onglets : travailler dans l'un garde les autres ouverts.
    const verifier = () => {
      const derniere = Number(localStorage.getItem(CLE_ACTIVITE) ?? Date.now());
      if (Date.now() - derniere > INACTIVITE_MS) signOut(auth).catch(() => undefined);
    };
    let ecrit = 0;
    const activite = () => {
      if (Date.now() - ecrit < 15_000) return;
      verifier();
      ecrit = Date.now();
      localStorage.setItem(CLE_ACTIVITE, String(ecrit));
    };
    activite();
    const evenements = ["pointerdown", "keydown", "wheel"] as const;
    evenements.forEach((e) => window.addEventListener(e, activite, { passive: true }));
    const minuterie = window.setInterval(verifier, 60_000);
    return () => {
      evenements.forEach((e) => window.removeEventListener(e, activite));
      window.clearInterval(minuterie);
    };
  }, [chargement, connecte]);
}

export const useSession = () => useContext(Contexte);
