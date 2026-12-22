import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db, exigerAdmin, exigerMemePays, exigerPasSoiMeme, journaliser, OPTIONS_APPEL, PAYS_DEFAUT } from "./commun.js";
import { onAppel } from "./limites.js";
import { notifier } from "./notifications.js";

/**
 * Argent reçu d'un client pour une commande qui n'aboutit pas (annulée, retournée, ou payée deux fois).
 * Chaque somme a sa fiche remboursements/{id}, écrite dans la même transaction que l'événement : FBO+ ne
 * peut pas garder l'argent d'un client sans que l'administration le voie. Le serveur n'envoie rien
 * lui-même : une personne rembourse depuis le compte marchand, puis note la référence de l'envoi.
 */
export function inscrireRemboursement(
  tx: Transaction,
  commandeId: string,
  commande: DocumentData,
  paiement: { montant: unknown; operateur?: unknown; reference?: unknown },
  motif: string,
) {
  const montant = Number(paiement.montant ?? 0);
  if (!(montant > 0)) return;
  // Même paiement, même fiche : un paiement n'est jamais à rembourser deux fois.
  const id = createHash("sha256").update(`${commandeId}|${paiement.operateur}|${paiement.reference}`).digest("hex").slice(0, 40);
  tx.create(db.doc(`remboursements/${id}`), {
    commandeId,
    titre: String(commande.titre ?? ""),
    fboId: String(commande.fboId ?? ""),
    pays: String(commande.pays || PAYS_DEFAUT),
    clientNom: String(commande.client?.nom ?? ""),
    clientTelephone: String(commande.client?.telephone ?? ""),
    montant,
    operateur: String(paiement.operateur ?? ""),
    reference: String(paiement.reference ?? ""),
    motif,
    statut: "a_rembourser",
    creeLe: FieldValue.serverTimestamp(),
  });
  tx.update(db.doc(`orders/${commandeId}`), { remboursement: { id, montant, statut: "a_rembourser" } });
}

/** Paiement mobile du client déjà reçu et vérifié. */
export const payeParClient = (c: DocumentData) => c.paiement?.mode === "mobile_money" && c.paiement?.statut === "confirme";

/** L'administration du pays note qu'elle a remboursé, avec la référence de l'envoi. */
export const confirmerRemboursement = onAppel("confirmerRemboursement", OPTIONS_APPEL, async (req) => {
  const admin = exigerAdmin(req);
  const d = (req.data ?? {}) as { id?: unknown; reference?: unknown };
  const id = typeof d.id === "string" ? d.id : "";
  if (!/^[0-9a-f]{40}$/.test(id)) throw new HttpsError("invalid-argument", "Remboursement inconnu.");
  const envoi = typeof d.reference === "string" ? d.reference.trim().slice(0, 60) : "";
  if (envoi.length < 4) throw new HttpsError("invalid-argument", "Indiquez la référence de l'envoi au client.");
  const ref = db.doc(`remboursements/${id}`);

  const r = await db.runTransaction(async (tx) => {
    const r = (await tx.get(ref)).data();
    if (!r) throw new HttpsError("not-found", "Remboursement introuvable.");
    exigerMemePays(req, r.pays);
    exigerPasSoiMeme(admin.uid, r.fboId);
    if (r.statut !== "a_rembourser") throw new HttpsError("failed-precondition", "Ce remboursement est déjà fait.");
    const refCommande = db.doc(`orders/${r.commandeId}`);
    const commande = (await tx.get(refCommande)).data();
    tx.update(ref, { statut: "rembourse", referenceEnvoi: envoi, remboursePar: admin.uid, rembourseLe: FieldValue.serverTimestamp() });
    if (commande?.remboursement?.id === id) tx.update(refCommande, { "remboursement.statut": "rembourse" });
    return r;
  });

  await journaliser("client_rembourse", admin.uid, id, { commandeId: r.commandeId, montant: r.montant, reference: envoi });
  if (r.fboId) {
    await notifier(
      String(r.fboId),
      "Client remboursé",
      `${Number(r.montant).toLocaleString("fr-FR")} FCFA ont été rendus pour la commande ${r.titre} (réf. ${envoi}).`,
      String(r.commandeId),
      `remboursement_${id}`,
    ).catch(() => {});
  }
  return { statut: "rembourse" };
});
