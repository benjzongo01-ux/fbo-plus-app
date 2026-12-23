import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { FieldValue } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { db, journaliser, OPTIONS_APPEL } from "./commun.js";
import { LIMITES, limiterDebit } from "./limites.js";

/**
 * Connexion par code reçu par email, sans mot de passe (comme Binance) :
 * 1. demanderCodeEmail : un code à 6 chiffres part vers l'adresse, valable 10 minutes ;
 * 2. verifierCodeEmail : le bon code donne un jeton de connexion ; l'adresse est alors prouvée.
 * Le compte est créé au premier code validé, puis initialiserProfil fait le reste (rôle, PIN).
 *
 * Sécurité : seule l'empreinte salée du code est gardée (collection codesEmail, illisible par les
 * clients), 5 essais au plus par code, un code ne sert qu'une fois, débit limité par appareil et par
 * adresse. Chaque demande a son propre code, lié à un numéro de demande secret rendu à l'appareil :
 * quelqu'un d'autre ne peut ni remplacer le code d'une personne, ni épuiser ses essais.
 * Les réponses sont les mêmes que l'adresse ait un compte ou non (sauf si le plafond du jour des
 * adresses sans compte est atteint : les comptes existants doivent pouvoir continuer à se connecter).
 *
 * Appareil reconnu : après un code validé, l'appareil garde un secret lié à cette adresse (collection
 * appareilsReconnus, empreinte seulement). Il ne connecte à rien ; il donne à cet appareil ses propres
 * limites d'envoi, pour qu'un attaquant aux nombreuses adresses IP ne prive personne de ses codes.
 *
 * Envoi : un document dans « mail », envoyé puis effacé par envoiEmail.ts (service Brevo).
 * Sur les émulateurs, le code s'affiche aussi dans le journal des fonctions.
 */
const DUREE_MS = 10 * 60 * 1000;
const ESSAIS_MAX = 5;
const APPAREIL_MS = 180 * 24 * 3600 * 1000;
const APPAREILS_MAX = 5;
const APPAREIL = /^[0-9a-f]{64}$/;
const DELAI_RENVOI_S = LIMITES.demanderCodeEmailRenvoi.fenetreS;
const DEMANDE = /^[0-9a-f]{32}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const empreinte = (texte: string) => createHash("sha256").update(texte).digest("hex");

function lireEmail(data: unknown) {
  const brut = (data as { email?: unknown } | null)?.email;
  const email = typeof brut === "string" ? brut.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new HttpsError("invalid-argument", "Adresse email invalide.");
  }
  return email;
}

/**
 * Adresse IP de l'appareil : la dernière de X-Forwarded-For, ajoutée par Google. Les précédentes
 * (et req.ip, qui rend la première) sont écrites par l'appelant, qui peut en inventer.
 */
export function adresseAppareil(req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } } | undefined): string {
  const entete = req?.headers["x-forwarded-for"];
  const liste = (Array.isArray(entete) ? entete.join(",") : typeof entete === "string" ? entete : "").split(",");
  return liste[liste.length - 1].trim() || req?.socket?.remoteAddress || "inconnue";
}

export const cle = (prefixe: string, valeur: string) => `${prefixe}_${empreinte(valeur).slice(0, 32)}`;

/** Le secret d'appareil envoyé, s'il a bien été donné à cette adresse et n'a pas expiré ; sinon null. */
async function appareilReconnu(data: unknown, email: string): Promise<string | null> {
  const secret = String((data as { appareil?: unknown } | null)?.appareil ?? "");
  if (!APPAREIL.test(secret)) return null;
  const d = (await db.doc(`appareilsReconnus/${empreinte(secret)}`).get()).data();
  return d && d.adresse === empreinte(email) && Date.now() < Number(d.expire) ? secret : null;
}

/** Reconnaît cet appareil pour cette adresse ; seuls les derniers appareils sont gardés. */
async function reconnaitreAppareil(email: string): Promise<string> {
  const appareils = db.collection("appareilsReconnus");
  const adresse = empreinte(email);
  const secret = randomBytes(32).toString("hex");
  const anciens = (await appareils.where("adresse", "==", adresse).limit(50).get()).docs
    .sort((a, b) => Number(b.data().expire) - Number(a.data().expire));
  const lot = db.batch();
  for (const d of anciens.slice(APPAREILS_MAX - 1)) lot.delete(d.ref);
  lot.create(appareils.doc(empreinte(secret)), { adresse, expire: Date.now() + APPAREIL_MS });
  await lot.commit();
  return secret;
}

/** Compte supprimé : plus aucune trace de ses appareils. */
export async function oublierAppareils(email: string) {
  const docs = await db.collection("appareilsReconnus").where("adresse", "==", empreinte(email.toLowerCase())).limit(100).get();
  await Promise.all(docs.docs.map((d) => d.ref.delete()));
}

function messageEmail(code: string) {
  return {
    subject: `${code} est votre code de connexion FBO+`,
    text:
      `Votre code de connexion FBO+ : ${code}\n\n` +
      "Il est valable 10 minutes. Ne le communiquez à personne, même pas à l'équipe FBO+.\n" +
      "Si vous n'avez pas demandé ce code, ignorez ce message.",
    html:
      `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;background:#0b0d12;color:#fff;border-radius:16px">` +
      `<h2 style="color:#d4af37;margin:0 0 12px">FBO+</h2>` +
      `<p>Votre code de connexion :</p>` +
      `<p style="font-size:34px;letter-spacing:8px;font-weight:bold;color:#d4af37;margin:12px 0">${code}</p>` +
      `<p style="color:#bbb">Valable 10 minutes. Ne le communiquez à personne, même pas à l'équipe FBO+.</p>` +
      `<p style="color:#888;font-size:12px">Si vous n'avez pas demandé ce code, ignorez ce message.</p></div>`,
  };
}

export const demanderCodeEmail = onCall(OPTIONS_APPEL, async (req) => {
  const email = lireEmail(req.data);
  const ip = adresseAppareil(req.rawRequest);
  const reconnu = await appareilReconnu(req.data, email);
  const couple = reconnu ? cle("appareil", reconnu) : cle("emailip", `${email}|${ip}`);
  // D'abord ce qui ne freine que l'appelant ; l'adresse n'est comptée que si un code part vraiment.
  if (!reconnu) await limiterDebit(cle("ip", ip), "demanderCodeEmailAppareil");
  await limiterDebit(couple, "demanderCodeEmailRenvoi");
  await limiterDebit(couple, "demanderCodeEmailCouple");
  await limiterDebit(couple, "demanderCodeEmailCoupleJour");
  if (!reconnu) {
    await limiterDebit(cle("email", email), "demanderCodeEmailAdresse");
    const connu = await getAuth().getUserByEmail(email).then(() => true, (e: { code?: string }) => {
      if (e.code !== "auth/user-not-found") throw e;
      return false;
    });
    if (connu) await limiterDebit("codes_adresses_connues", "demanderCodeEmailConnus");
    else await limiterDebit("codes_nouvelles_adresses", "demanderCodeEmailNouveaux");
  }

  const codes = db.collection("codesEmail");
  const adresse = empreinte(email);
  const demande = randomBytes(16).toString("hex");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const sel = randomBytes(16).toString("hex");
  const maintenant = Date.now();

  const lot = db.batch();
  // Ménage : les anciens codes expirés de cette adresse.
  for (const d of (await codes.where("adresse", "==", adresse).limit(100).get()).docs) {
    if (maintenant > Number(d.data().expire)) lot.delete(d.ref);
  }
  lot.create(codes.doc(empreinte(demande)), { adresse, empreinte: empreinte(sel + code), sel, essais: 0, expire: maintenant + DUREE_MS });
  lot.create(db.collection("mail").doc(), { to: email, message: messageEmail(code), creeLe: FieldValue.serverTimestamp() });
  await lot.commit();
  if (process.env.FUNCTIONS_EMULATOR === "true") logger.info(`Émulateurs : code de connexion de ${email} : ${code}`);
  return { envoye: true, demande, validiteMinutes: DUREE_MS / 60000, renvoiSecondes: DELAI_RENVOI_S };
});

export const verifierCodeEmail = onCall(OPTIONS_APPEL, async (req) => {
  const email = lireEmail(req.data);
  const brut = (req.data as { code?: unknown } | null)?.code;
  const code = typeof brut === "string" ? brut.replace(/\D/g, "") : "";
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Le code a 6 chiffres.");
  const demande = String((req.data as { demande?: unknown }).demande ?? "");
  if (!DEMANDE.test(demande)) throw new HttpsError("invalid-argument", "Demandez un nouveau code.");
  const reconnu = await appareilReconnu(req.data, email);
  await limiterDebit(reconnu ? cle("appareil", reconnu) : cle("ip", adresseAppareil(req.rawRequest)), "verifierCodeEmailAppareil");

  const ref = db.doc(`codesEmail/${empreinte(demande)}`);
  const resultat = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (!d || d.adresse !== empreinte(email) || Date.now() > Number(d.expire)) {
      return "expire" as const;
    }
    const attendu = Buffer.from(String(d.empreinte), "hex");
    const recu = Buffer.from(empreinte(String(d.sel) + code), "hex");
    if (attendu.length === recu.length && timingSafeEqual(attendu, recu)) {
      tx.delete(ref); // un code ne sert qu'une fois
      return "ok" as const;
    }
    const essais = Number(d.essais ?? 0) + 1;
    if (essais >= ESSAIS_MAX) tx.delete(ref);
    else tx.update(ref, { essais });
    return ESSAIS_MAX - essais;
  });

  if (resultat === "expire") {
    throw new HttpsError("deadline-exceeded", "Ce code a expiré ou n'existe plus. Demandez un nouveau code.");
  }
  if (resultat !== "ok") {
    throw new HttpsError(
      "permission-denied",
      resultat > 0
        ? `Code incorrect. Essais restants : ${resultat}.`
        : "Code incorrect, trop d'essais. Demandez un nouveau code.",
      { essaisRestants: resultat },
    );
  }

  // L'adresse est prouvée : compte existant (Google ou email) ou nouveau compte.
  const auth = getAuth();
  let uid: string;
  try {
    const existant = await auth.getUserByEmail(email);
    uid = existant.uid;
    if (existant.disabled) throw new HttpsError("permission-denied", "Ce compte est suspendu.");
    if (!existant.emailVerified) {
      // Compte créé avant que l'adresse soit prouvée : n'importe qui a pu le créer avec un mot de passe.
      // Ce mot de passe n'a jamais été prouvé : on le remplace par un secret aléatoire que personne ne connaît
      // et on coupe les sessions ouvertes avec, sinon son auteur garderait l'accès au compte du vrai propriétaire.
      // (Le propriétaire peut toujours en choisir un par « mot de passe oublié ».)
      // De même pour un numéro ou un compte Google attachés avant : ils ouvriraient encore ce compte. Et ses
      // téléphones ne reçoivent plus les notifications.
      const motDePasse = existant.providerData.some((p) => p.providerId === "password");
      const autres = existant.providerData.map((p) => p.providerId).filter((p) => p !== "password");
      await auth.updateUser(uid, {
        emailVerified: true,
        ...(motDePasse ? { password: randomBytes(32).toString("base64url") } : {}),
        ...(autres.length ? { providersToUnlink: autres } : {}),
      });
      await auth.revokeRefreshTokens(uid);
      const jetons = await db.collection("fcmTokens").where("userId", "==", uid).get();
      await Promise.all(jetons.docs.map((j) => j.ref.delete()));
      if (autres.length) await journaliser("connexions_non_prouvees_retirees", uid, uid, { connexions: autres });
      if (motDePasse) await journaliser("mot_de_passe_non_prouve_retire", uid, uid, {});
    }
  } catch (e) {
    if ((e as { code?: string }).code !== "auth/user-not-found") throw e;
    uid = (await auth.createUser({ email, emailVerified: true })).uid;
    await journaliser("compte_cree_par_code_email", uid, uid, {});
  }
  return { jeton: await auth.createCustomToken(uid), appareil: reconnu ?? (await reconnaitreAppareil(email)) };
});
