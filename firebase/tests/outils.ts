import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp as initClient } from "firebase/app";
import { connectAuthEmulator, getAuth as getClientAuth, signInWithCustomToken } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

export const PROJET = "demo-fbo-plus";
const REGION = "europe-west1";
const applis: ReturnType<typeof initClient>[] = [];
// Point de départ tiré au hasard : chaque fichier de tests a ses propres numéros (sinon doublons).
let numero = 40000000 + Math.floor(Math.random() * 5999) * 10000;

export function preparerAdmin() {
  if (getApps().length === 0) initializeApp({ projectId: PROJET });
}

export const fermerApplis = () => Promise.all(applis.splice(0).map((a) => deleteApp(a)));

export const adminDb = () => getFirestore();

export const telephone = () => `+2265${++numero}`;

export async function compte(role?: string, profil: Record<string, unknown> = {}) {
  const uid = randomUUID();
  await getAuth().createUser({ uid, phoneNumber: telephone() });
  // Le personnel et les livreurs travaillent dans un pays, le Burkina Faso par défaut.
  const pays = (profil.pays as string | undefined) ?? "Burkina Faso";
  if (role) await getAuth().setCustomUserClaims(uid, role === "fbo" ? { role } : { role, pays });
  const kyc = role === "livreur" ? { kyc: { statut: "valide" } } : {};
  await getFirestore().doc(`users/${uid}`).set({ role: role ?? null, statut: "actif", pays, ...kyc, ...profil });

  const app = initClient({ apiKey: "demo", projectId: PROJET }, uid);
  applis.push(app);
  const auth = getClientAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  await signInWithCustomToken(auth, await getAuth().createCustomToken(uid));
  const functions = getFunctions(app, REGION);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);

  return {
    uid,
    appeler: async (nom: string, data: unknown = {}) =>
      (await httpsCallable(functions, nom)(data)).data as Record<string, any>,
  };
}

/** Dépose une vraie petite image à ce chemin, comme le fait l'application avant d'appeler le serveur. */
export async function photo(chemin: string, contentType = "image/jpeg") {
  await getStorage().bucket(`${PROJET}.appspot.com`).file(chemin).save(Buffer.from([1, 2, 3]), { contentType, resumable: false });
  return chemin;
}

export const codeErreur = (p: Promise<unknown>) =>
  p.then(
    () => "aucune erreur",
    (e: { code: string }) => e.code,
  );

export const cle = () => randomUUID();
