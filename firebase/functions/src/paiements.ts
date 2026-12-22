import { randomBytes } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { AGREGATEUR, deviseDe, ecarts, lienSur, type Agregateur } from "./agregateur.js";
import { db, exigerConnexion, journaliser, MAX_INSTANCES, OPTIONS_APPEL } from "./commun.js";
import { onAppel } from "./limites.js";
import { inscrireRemboursement } from "./remboursements.js";
import { identiteDe, lireWallet, mouvementSysteme } from "./wallet.js";

/**
 * Paiements par agrégateur.
 *
 * Chaque paiement a sa fiche intentionsPaiement/{reference}, illisible par les applications : ce que
 * FBO+ attend (montant, devise, bénéficiaire). Une notification reçue n'est jamais crue : elle dit
 * seulement quel paiement revérifier. Le serveur interroge alors l'agrégateur et ne crédite que si
 * référence, montant et devise sont exacts, une seule fois.
 */
export interface Intention {
  type: "depot" | "livraison";
  /** Document du dépôt (depots) ou de la livraison (paiements). */
  cibleId: string;
  uid: string;
  montant: number;
  devise: string;
}

/** Pas plus d'une vérification par paiement dans ce délai : protège le quota chez l'agrégateur. */
const DELAI_VERIFICATION_MS = 5000;
const REFERENCE = /^FBO-[0-9A-F]{32}$/;
const refIntention = (reference: string) => db.doc(`intentionsPaiement/${reference}`);

export const nouvelleReference = () => `FBO-${randomBytes(16).toString("hex").toUpperCase()}`;

export function exigerAgregateur(message: string): Agregateur {
  if (!AGREGATEUR) throw new HttpsError("unavailable", message);
  return AGREGATEUR;
}

/**
 * Refuse les pays dont la monnaie n'est pas réglée. Prix et wallets sont en francs CFA : sans ce refus,
 * 100 000 francs guinéens déposés deviendraient 100 000 francs CFA, qui en valent bien plus.
 */
export function exigerDevise(pays: string, message = "Les paiements ne sont pas encore ouverts dans ce pays."): string {
  const devise = deviseDe(pays);
  if (!devise) throw new HttpsError("unavailable", message);
  return devise;
}

/** À appeler dans la transaction qui crée le dépôt ou le paiement. */
export function creerIntention(tx: Transaction, agregateur: Agregateur, reference: string, intention: Intention) {
  tx.create(refIntention(reference), {
    ...intention,
    reference,
    fournisseur: agregateur.nom,
    statut: "en_attente",
    transactionId: null,
    lien: null,
    verifieA: 0,
    creeLe: FieldValue.serverTimestamp(),
  });
}

/** Lien déjà ouvert pour ce paiement, ou null. */
export async function lienDe(reference: unknown): Promise<string | null> {
  if (typeof reference !== "string" || !REFERENCE.test(reference)) return null;
  return ((await refIntention(reference).get()).data()?.lien as string | undefined) ?? null;
}

/** Ouvre le paiement chez l'agrégateur, hors transaction, et ne rend qu'un lien vérifié. */
export async function ouvrirPaiement(
  agregateur: Agregateur,
  reference: string,
  detail: { description: string; operateur: string; numero: string | null },
): Promise<string> {
  const ref = refIntention(reference);
  const i = (await ref.get()).data() as Intention;
  try {
    const { transactionId, lien } = await agregateur.creer({ reference, montant: i.montant, devise: i.devise, ...detail });
    if (!transactionId || !lienSur(lien, agregateur.domaines)) throw new Error("réponse ou lien de paiement refusé");
    await ref.update({ transactionId, lien });
    return lien;
  } catch (e) {
    // Le message d'erreur du fournisseur peut contenir la requête : seul son type est journalisé.
    logger.error("Ouverture du paiement impossible", { reference, erreur: (e as Error)?.name });
    await db.runTransaction(async (tx) => {
      tx.update(ref, { statut: "echoue" });
      tx.update(cibleDe(i), { statut: "echoue", termineLe: FieldValue.serverTimestamp() });
    });
    throw new HttpsError("unavailable", "Le service de paiement ne répond pas. Réessayez dans un instant.");
  }
}

const cibleDe = (i: Intention) => db.doc(`${i.type === "depot" ? "depots" : "paiements"}/${i.cibleId}`);

export type Issue = "confirme" | "echoue" | "en_attente" | "anomalie" | "patienter" | "inconnu";

/** Demande l'état réel à l'agrégateur, puis règle le paiement. Peut être rappelée sans risque. */
export async function verifierEtRegler(agregateur: Agregateur, reference: string, maintenant = Date.now()): Promise<Issue> {
  if (!REFERENCE.test(reference)) return "inconnu";
  const ref = refIntention(reference);
  const prise = await db.runTransaction(async (tx) => {
    const i = (await tx.get(ref)).data();
    if (!i || i.fournisseur !== agregateur.nom) return "inconnu" as const;
    if (i.statut === "confirme" || i.statut === "anomalie") return i.statut as "confirme" | "anomalie";
    if (!i.transactionId || maintenant - Number(i.verifieA) < DELAI_VERIFICATION_MS) return "patienter" as const;
    tx.update(ref, { verifieA: maintenant });
    return { transactionId: String(i.transactionId) };
  });
  if (typeof prise === "string") return prise;

  const recu = await agregateur.verifier(prise.transactionId);
  if (recu.statut === "en_attente") return "en_attente";

  const { issue, motif } = await db.runTransaction(async (tx): Promise<{ issue: Issue; motif?: string }> => {
    const i = (await tx.get(ref)).data() as Intention & { statut: string; reference: string };
    // Deux vérifications en même temps : la seconde ne crédite rien.
    if (i.statut === "confirme" || i.statut === "anomalie") return { issue: i.statut };
    const anomalie = (motif: string) => {
      tx.update(ref, { statut: "anomalie", motif, recu: { montant: recu.montant ?? null, devise: recu.devise ?? null }, termineLe: FieldValue.serverTimestamp() });
      return { issue: "anomalie" as const, motif };
    };
    const differences = ecarts(i, recu);
    if (recu.statut === "echoue") {
      // Un échec qui parle d'un autre paiement ne change rien.
      if (differences.includes("reference")) return anomalie("reference");
      const cible = (await tx.get(cibleDe(i))).data();
      if (cible?.reference === i.reference && cible.statut === "en_attente") {
        tx.update(cibleDe(i), { statut: "echoue", termineLe: FieldValue.serverTimestamp() });
      }
      tx.update(ref, { statut: "echoue", termineLe: FieldValue.serverTimestamp() });
      return { issue: "echoue" };
    }
    if (differences.length) return anomalie(differences.join(", "));

    const refus = i.type === "depot" ? await reglerDepot(tx, i) : await reglerLivraison(tx, i);
    if (refus) return anomalie(refus);
    tx.update(ref, { statut: "confirme", termineLe: FieldValue.serverTimestamp() });
    return { issue: "confirme" };
  });
  if (motif) {
    logger.error("Paiement à contrôler à la main", { reference, motif });
    await journaliser("paiement_anomalie", "systeme", reference, { motif });
  }
  return issue;
}

/** Rend un motif de refus, ou null si le wallet est crédité. */
async function reglerDepot(tx: Transaction, i: Intention & { reference: string }): Promise<string | null> {
  const ref = cibleDe(i);
  const depot = (await tx.get(ref)).data();
  if (!depot || depot.uid !== i.uid || depot.reference !== i.reference || depot.montant !== i.montant) return "dépôt différent";
  if (depot.statut === "confirme") return "dépôt déjà confirmé";
  const wallet = await lireWallet(tx, i.uid);
  const qui = await identiteDe(tx, i.uid);
  mouvementSysteme(tx, i.uid, wallet, qui, {
    montant: i.montant,
    type: "depot",
    libelle: `Dépôt ${depot.operateur}`,
    reference: i.cibleId,
    auteurId: "agregateur",
  });
  tx.update(ref, { statut: "confirme", termineLe: FieldValue.serverTimestamp() });
  return null;
}

async function reglerLivraison(tx: Transaction, i: Intention & { reference: string }): Promise<string | null> {
  const refCommande = db.doc(`orders/${i.cibleId}`);
  const [paiement, livraison, commande] = (await tx.getAll(cibleDe(i), db.doc(`deliveries/${i.cibleId}`), refCommande)).map((s) => s.data());
  if (!paiement || !livraison || !commande) return "commande introuvable";
  // Espèces encaissées, retour, annulation ou montant modifié entre-temps : une personne doit trancher.
  // Montant et devise sont exacts, l'argent est donc bien arrivé : il est à rendre au client.
  const enTrop = (motif: string) => {
    inscrireRemboursement(tx, i.cibleId, commande, { montant: i.montant, operateur: paiement.operateur, reference: i.reference }, motif);
    return motif;
  };
  if (paiement.statut === "confirme" || commande.paiement?.statut === "confirme") return enTrop("commande déjà payée");
  if (livraison.statut !== "en_livraison") return enTrop("livraison plus en cours");
  if (Number(livraison.montantAEncaisser) !== i.montant) return enTrop("montant de la commande modifié");
  tx.update(cibleDe(i), { statut: "confirme", reference: i.reference, termineLe: FieldValue.serverTimestamp() });
  tx.update(refCommande, {
    paiement: { mode: "mobile_money", statut: "confirme", montant: i.montant, operateur: paiement.operateur, reference: i.reference },
  });
  return null;
}

/** Traite une notification et rend le code HTTP : au-delà de 500, l'agrégateur réessaiera plus tard. */
export async function traiterNotification(
  agregateur: Agregateur | null,
  requete: { methode: string; corps: unknown; corpsBrut: Buffer; entetes: Record<string, unknown> },
): Promise<number> {
  if (!agregateur) return 404;
  if (requete.methode !== "POST") return 405;
  if (requete.corpsBrut.length > 20_000) return 413;
  if (agregateur.signatureValide && !agregateur.signatureValide(requete.corpsBrut, requete.entetes)) return 401;
  const reference = agregateur.lireReference(requete.corps);
  if (!reference) return 400;
  try {
    return (await verifierEtRegler(agregateur, reference)) === "patienter" ? 503 : 200;
  } catch (e) {
    logger.error("Vérification du paiement impossible", { erreur: (e as Error)?.name });
    return 503;
  }
}

/** Adresse appelée par l'agrégateur. Publique par nature : elle ne fait que déclencher une vérification. */
export const notificationPaiement = onRequest(
  { region: OPTIONS_APPEL.region, maxInstances: MAX_INSTANCES, cors: false },
  async (req, res) => {
    const code = await traiterNotification(AGREGATEUR, {
      methode: req.method,
      corps: req.body,
      corpsBrut: req.rawBody ?? Buffer.alloc(0),
      entetes: req.headers,
    });
    res.status(code).send(code === 200 ? "OK" : "");
  },
);

/** « J'ai payé » : revérifie auprès de l'agrégateur, au cas où sa notification serait perdue. */
export const verifierPaiement = onAppel("verifierPaiement", OPTIONS_APPEL, async (req) => {
  const uid = exigerConnexion(req);
  const agregateur = exigerAgregateur("Le paiement mobile n'est pas encore ouvert.");
  const reference = String((req.data as { reference?: unknown } | null)?.reference ?? "");
  return { statut: await verifierPourUtilisateur(agregateur, uid, reference) };
});

export async function verifierPourUtilisateur(agregateur: Agregateur, uid: string, reference: string): Promise<Issue> {
  const i = REFERENCE.test(reference) ? (await refIntention(reference).get()).data() : undefined;
  if (!i || i.uid !== uid) throw new HttpsError("not-found", "Paiement introuvable.");
  return verifierEtRegler(agregateur, reference);
}
