import { HttpsError } from "firebase-functions/v2/https";
import { db } from "./commun.js";

/**
 * Le jeton de connexion garde l'ancien rôle jusqu'à une heure. On relit donc le profil à chaque appel :
 * un compte suspendu ou supprimé, ou dont le rôle ou le pays vient de changer, est arrêté tout de suite.
 * Les règles Firestore et Storage font la même vérification.
 */
export async function exigerCompteAJour(uid: string, jeton: Record<string, unknown>, action: string) {
  const profil = (await db.doc(`users/${uid}`).get()).data();
  if (profil && ["suspendu", "supprime"].includes(String(profil.statut))) {
    // À la connexion, « permission-denied » ferait supprimer par l'application un compte jamais invité.
    throw new HttpsError(action === "initialiserProfil" ? "failed-precondition" : "permission-denied", "Ce compte est suspendu.");
  }
  // Fait partie de la connexion : le profil ou le rôle peuvent justement être en cours de création.
  if (action === "initialiserProfil") return;
  const role = String(jeton.role ?? "");
  if (!role) return; // visiteur de boutique ou compte sans rôle : chaque fonction décide
  const paysChange = role !== "fbo" && !!jeton.pays && profil?.pays !== jeton.pays;
  if (!profil || profil.role !== role || paysChange) {
    throw new HttpsError("permission-denied", "Vos droits ont changé : déconnectez-vous puis reconnectez-vous.");
  }
}
