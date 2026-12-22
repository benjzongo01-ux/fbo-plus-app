import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Timestamp } from "firebase-admin/firestore";
import { defineSecret } from "firebase-functions/params";
import { HttpsError } from "firebase-functions/v2/https";
import { onAppel } from "./limites.js";
import { notifier } from "./notifications.js";
import { db, exigerConnexion, journaliser, OPTIONS_APPEL } from "./commun.js";

const PIN_PEPPER = defineSecret("PIN_PEPPER");
export const OPTIONS_PIN = { ...OPTIONS_APPEL, secrets: [PIN_PEPPER] };

const ESSAIS_MAX = 5;
/** Durée du blocage : 15 minutes, puis 1 heure, puis 24 heures tant que le bon code n'est pas donné. */
const BLOCAGES_MS = [15 * 60 * 1000, 3600 * 1000, 24 * 3600 * 1000];
const FRAICHEUR_OTP_S = 5 * 60;
/** PIN remplacé sans l'ancien : le vrai propriétaire a ce délai pour réagir avant tout retrait. */
const ATTENTE_RETRAIT_MS = 24 * 3600 * 1000;

const deriver = promisify(scrypt) as (
  mot: string,
  sel: Buffer,
  longueur: number,
) => Promise<Buffer>;

function lirePin(valeur: unknown): string {
  if (typeof valeur !== "string" || !/^\d{4}$/.test(valeur)) {
    throw new HttpsError("invalid-argument", "Le PIN doit contenir 4 chiffres.");
  }
  return valeur;
}

/** Les premiers codes qu'un voleur essaierait : 0000, 1111, 1234, 4321… */
function refuserPinFacile(pin: string) {
  if (/^(\d)\1{3}$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) {
    throw new HttpsError("invalid-argument", "Ce code est trop facile à deviner. Choisissez-en un autre.");
  }
}

const empreinte = (pin: string, sel: Buffer) => deriver(pin + PIN_PEPPER.value(), sel, 32);

/** Compare le PIN et tient le compteur d'échecs, partagé par toutes les vérifications. */
async function controlerPin(uid: string, pin: string) {
  const ref = db.doc(`userSecrets/${uid}`);

  // La transaction empêche des essais parallèles de contourner le compteur d'échecs.
  const resultat = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("failed-precondition", "Aucun code PIN défini : créez-le d'abord.");

    const s = snap.data()!;
    const bloqueJusqua = s.bloqueJusqua as Timestamp | null;
    if (bloqueJusqua && bloqueJusqua.toMillis() > Date.now()) {
      throw new HttpsError("resource-exhausted", "Trop d'essais. Réessayez plus tard.");
    }

    const attendu = Buffer.from(s.hash as string, "base64");
    const calcule = await empreinte(pin, Buffer.from(s.sel as string, "base64"));

    if (timingSafeEqual(attendu, calcule)) {
      tx.update(ref, { echecs: 0, blocages: 0, bloqueJusqua: null });
      return { valide: true, essaisRestants: ESSAIS_MAX };
    }

    const echecs = Number(s.echecs ?? 0) + 1;
    if (echecs >= ESSAIS_MAX) {
      const blocages = Number(s.blocages ?? 0);
      const duree = BLOCAGES_MS[Math.min(blocages, BLOCAGES_MS.length - 1)];
      tx.update(ref, { echecs: 0, blocages: blocages + 1, bloqueJusqua: Timestamp.fromMillis(Date.now() + duree) });
      return { valide: false, essaisRestants: 0 };
    }
    tx.update(ref, { echecs });
    return { valide: false, essaisRestants: ESSAIS_MAX - echecs };
  });

  if (!resultat.valide && resultat.essaisRestants === 0) {
    await journaliser("pin_bloque", uid, uid);
    await notifier(
      uid,
      "Code PIN bloqué",
      "Plusieurs faux codes PIN viennent d'être essayés sur votre compte. Si ce n'est pas vous, contactez tout de suite FBO+.",
      "",
      `pinbloque_${Date.now()}`,
    ).catch(() => {});
  }
  return resultat;
}

/** Pour une opération sensible (retrait) : refuse si le PIN est absent ou faux. */
export async function exigerPinValide(uid: string, valeur: unknown) {
  if (typeof valeur !== "string" || !/^\d{4}$/.test(valeur)) {
    throw new HttpsError("permission-denied", "Confirmez avec votre code PIN.");
  }
  const r = await controlerPin(uid, valeur);
  if (!r.valide) {
    throw new HttpsError(
      r.essaisRestants === 0 ? "resource-exhausted" : "permission-denied",
      r.essaisRestants === 0 ? "Trop d'essais. Réessayez plus tard." : `Code PIN incorrect. Essais restants : ${r.essaisRestants}.`,
    );
  }
}

/** Refuse un retrait pendant les 24 heures qui suivent un PIN remplacé sans l'ancien. */
export async function exigerRetraitsOuverts(uid: string) {
  const jusqua = (await db.doc(`userSecrets/${uid}`).get()).data()?.retraitsBloquesJusqua as Timestamp | undefined;
  if (jusqua && jusqua.toMillis() > Date.now()) {
    const heures = Math.ceil((jusqua.toMillis() - Date.now()) / 3_600_000);
    throw new HttpsError(
      "failed-precondition",
      `Votre code PIN a été remplacé sans l'ancien : par sécurité, les retraits rouvrent dans ${heures} h.`,
    );
  }
}

/**
 * Créer le PIN exige une connexion de moins de 5 minutes. Le remplacer exige le PIN actuel ; à défaut
 * (PIN oublié), une connexion récente suffit, mais les retraits sont alors bloqués 24 heures.
 */
export const definirPin = onAppel("definirPin", OPTIONS_PIN, async (req) => {
  const uid = exigerConnexion(req);
  const { pin: valeur, pinActuel } = (req.data ?? {}) as { pin?: unknown; pinActuel?: unknown };
  const pin = lirePin(valeur);
  refuserPinFacile(pin);

  const ref = db.doc(`userSecrets/${uid}`);
  const avant = (await ref.get()).data();
  const authTime = Number(req.auth?.token.auth_time ?? 0);
  const prouve = !!avant && pinActuel !== undefined;
  if (prouve) {
    if (!(await controlerPin(uid, lirePin(pinActuel))).valide) {
      throw new HttpsError("permission-denied", "PIN actuel incorrect.");
    }
  } else if (Date.now() / 1000 - authTime > FRAICHEUR_OTP_S) {
    throw new HttpsError("failed-precondition", "Reconnectez-vous, puis choisissez votre code PIN.");
  }
  const oublie = !!avant && !prouve;
  // Un blocage en cours reste : changer encore le PIN ne le lève pas.
  const blocage = oublie ? Timestamp.fromMillis(Date.now() + ATTENTE_RETRAIT_MS) : (avant?.retraitsBloquesJusqua ?? null);

  const sel = randomBytes(16);
  const hash = await empreinte(pin, sel);
  await ref.set({
    hash: hash.toString("base64"),
    sel: sel.toString("base64"),
    echecs: 0,
    bloqueJusqua: null,
    retraitsBloquesJusqua: blocage,
  });
  await journaliser(oublie ? "pin_remplace_sans_ancien" : "pin_defini", uid, uid);
  if (oublie) {
    await notifier(
      uid,
      "Code PIN remplacé",
      "Votre code PIN vient d'être remplacé sans l'ancien. Les retraits sont bloqués 24 heures. Si ce n'est pas vous, contactez tout de suite FBO+.",
      "",
      `pin_${uid}_${Date.now()}`,
    ).catch(() => {});
  }

  return { ok: true };
});

export const verifierPin = onAppel("verifierPin", OPTIONS_PIN, async (req) => {
  const uid = exigerConnexion(req);
  return controlerPin(uid, lirePin((req.data as { pin?: unknown } | null)?.pin));
});
