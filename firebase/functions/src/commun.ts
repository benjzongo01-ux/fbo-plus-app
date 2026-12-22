import { getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { CallableRequest, HttpsError } from "firebase-functions/v2/https";

if (getApps().length === 0) initializeApp();

export const db = getFirestore();

export const ROLES = [
  "fbo",
  "livreur",
  "operateur",
  "gestionnaire_stock",
  // Correspondant au siège Forever : dépose les validations et scanne les reçus (FBO+ Siège).
  "correspondant",
  "admin",
  "super_admin",
] as const;

export type Role = (typeof ROLES)[number];

export const ROLES_ADMIN: readonly string[] = ["admin", "super_admin"];

/**
 * Plafond de serveurs par fonction : sous une rafale, Firebase met les appels en file d'attente
 * au lieu de multiplier les machines. La facture reste bornée, même en cas d'attaque.
 */
export const MAX_INSTANCES = 10;

export const OPTIONS_APPEL = {
  region: "europe-west1",
  maxInstances: MAX_INSTANCES,
  // L'émulateur ne reçoit pas de jeton App Check.
  enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== "true",
};

export function exigerConnexion(req: CallableRequest<unknown>): string {
  if (!req.auth) throw new HttpsError("unauthenticated", "Connexion requise.");
  return req.auth.uid;
}

/** Comptes, rôles, catalogue, tarifs et maintenance : réservés au super administrateur. */
export function exigerSuperAdmin(req: CallableRequest<unknown>): { uid: string; role: string; pays: string } {
  const uid = exigerConnexion(req);
  if (req.auth?.token.role !== "super_admin") {
    throw new HttpsError("permission-denied", "Action réservée au super administrateur.");
  }
  return { uid, role: "super_admin", pays: paysDe(req) };
}

export function exigerAdmin(req: CallableRequest<unknown>): { uid: string; role: string; pays: string } {
  const uid = exigerConnexion(req);
  const role = String(req.auth?.token.role ?? "");
  if (!ROLES_ADMIN.includes(role)) {
    throw new HttpsError("permission-denied", "Action réservée aux administrateurs.");
  }
  return { uid, role, pays: paysDe(req) };
}

/** Pays où FBO+ opère, chacun géré par sa propre administration. */
export const PAYS = ["Burkina Faso", "Côte d'Ivoire", "Sénégal", "Guinée"];

/** Données d'avant la gestion par pays : elles relèvent du Burkina Faso. */
export const PAYS_DEFAUT = "Burkina Faso";

export function estPays(valeur: unknown): valeur is string {
  return typeof valeur === "string" && PAYS.includes(valeur);
}

export function paysDe(req: CallableRequest<unknown>): string {
  return String(req.auth?.token.pays ?? "");
}

/** Le personnel n'agit que dans son pays ; le super administrateur partout. */
export function exigerMemePays(req: CallableRequest<unknown>, pays: unknown): void {
  if (req.auth?.token.role === "super_admin") return;
  const sien = paysDe(req);
  if (!sien || sien !== (typeof pays === "string" && pays ? pays : PAYS_DEFAUT)) {
    throw new HttpsError("permission-denied", "Cela relève de l'administration d'un autre pays.");
  }
}

/** Un membre du personnel a pu être distributeur ou livreur avant : il ne décide pas pour son propre argent. */
export function exigerPasSoiMeme(uid: string, ...interesses: unknown[]): void {
  if (interesses.includes(uid)) {
    throw new HttpsError("permission-denied", "Cet argent vous concerne : un autre membre de l'administration doit décider.");
  }
}

export function estRole(valeur: unknown): valeur is Role {
  return typeof valeur === "string" && (ROLES as readonly string[]).includes(valeur);
}

/** Seul un super_admin peut attribuer ou modifier un rôle d'administration. */
export function exigerDroitSurRole(roleAppelant: string, role: string | undefined): void {
  if (role && ROLES_ADMIN.includes(role) && roleAppelant !== "super_admin") {
    throw new HttpsError("permission-denied", "Action réservée au super administrateur.");
  }
}

export async function journaliser(
  action: string,
  auteurId: string,
  cibleId: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await db.collection("auditLogs").add({
    action,
    auteurId,
    cibleId,
    details,
    date: FieldValue.serverTimestamp(),
  });
}
