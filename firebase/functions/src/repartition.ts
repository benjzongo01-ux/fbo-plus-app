import type { Agregateur } from "./agregateur.js";
import { DocumentReference, FieldValue, Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { HttpsError } from "firebase-functions/v2/https";
import { db, exigerMemePays, exigerPasSoiMeme, journaliser, OPTIONS_APPEL, PAYS_DEFAUT } from "./commun.js";
import { onAppel } from "./limites.js";
import { notifier } from "./notifications.js";
import { inscrireRemboursement } from "./remboursements.js";
import { creerIntention, exigerAgregateur, exigerDevise, lienDe, nouvelleReference, ouvrirPaiement } from "./paiements.js";
import { identiteDe, lireWallet, mouvementSysteme, numeroMobile, operateurDuPays, paiementSimule } from "./wallet.js";

/**
 * Répartition automatique de l'argent d'une commande livrée, puis régularisation au siège.
 *
 * 1. Le client paie le prix annoncé par le distributeur (et la livraison si elle lui est facturée) :
 *    par mobile money au moment de la livraison (de préférence), ou en espèces au livreur.
 * 2. Dès que l'argent est sur la plateforme (paiement confirmé, ou espèces remises et confirmées
 *    par l'administration), il est réparti en une seule transaction :
 *    - réserve de validation : ce que le siège facturera (prix appris des factures, sinon prix
 *      public moins la remise du grade, ajusté par le coefficient du pays) ;
 *    - livraison : commission du livreur (dans son wallet), le reste à la plateforme ;
 *    - commission FBO+ (réglable par pays, nulle par défaut) ;
 *    - bénéfice du distributeur : tout le reste, dans son wallet. Négatif, il devient une dette.
 * 3. À la validation du lot au siège, la facture réelle est saisie : surplus rendu au distributeur,
 *    déficit prélevé (dette si le solde ne suffit pas). Les prix facturés sont retenus pour la suite.
 *
 * Sécurité : tous les montants viennent du serveur (jamais de l'application), chaque répartition
 * est faite une seule fois (drapeau dans la commande, dans la même transaction), la somme des
 * parts est vérifiée égale à l'encaissement, et tout est journalisé.
 */

const ROLES_CAISSE = ["operateur", "admin", "super_admin"];

interface Ligne {
  produitId: string;
  quantite: number;
  prixUnitaire: number;
}

const cleePrix = (pays: string, remise: number, produitId: string) => `${pays}__${remise}__${produitId}`;

/** Fourchette plausible d'un prix du siège autour du prix remisé (même bornes que le coefficient). */
const PRIX_MIN = 0.8;
const PRIX_MAX = 1.5;
const prixPlausible = (prix: unknown, prixRemise: number) =>
  Number.isInteger(prix) && (prix as number) >= Math.floor(prixRemise * PRIX_MIN) && (prix as number) <= Math.ceil(prixRemise * PRIX_MAX);

/** Réglages financiers d'un pays (tarifsPays), avec des valeurs prudentes par défaut. */
async function finances(tx: Transaction, pays: string) {
  const t = (await tx.get(db.doc(`tarifsPays/${pays || PAYS_DEFAUT}`))).data() ?? {};
  const coef = Number(t.coefValidation ?? 1);
  return {
    // Taxes et timbres du siège, appris des factures (1 = aucune différence avec le prix remisé).
    coefValidation: coef >= 0.8 && coef <= 1.5 ? coef : 1,
    // Petite marge retenue en plus, rendue à la régularisation (0 % par défaut).
    margeSecuritePct: Math.min(Math.max(Number(t.margeSecuritePct ?? 0), 0), 10),
    commissionPlateformeFixe: Math.max(Math.trunc(Number(t.commissionPlateformeFixe ?? 0)), 0),
    commissionPlateformePct: Math.min(Math.max(Number(t.commissionPlateformePct ?? 0), 0), 50),
  };
}

/** Ce que le siège devrait facturer pour ces produits, à ce grade, dans ce pays. Lectures seules. */
async function estimerValidation(tx: Transaction, pays: string, remise: number, lignes: Ligne[], coef: number) {
  const appris = lignes.length ? await tx.getAll(...lignes.map((l) => db.doc(`prixValidation/${cleePrix(pays, remise, l.produitId)}`))) : [];
  let total = 0;
  lignes.forEach((l, i) => {
    const prixAppris = appris[i]?.data()?.prix;
    // Un prix appris hors fourchette (saisie fausse) est ignoré : on revient au calcul.
    const unitaire = prixPlausible(prixAppris, l.prixUnitaire * (1 - remise / 100))
      ? (prixAppris as number)
      : Math.ceil(l.prixUnitaire * (1 - remise / 100) * coef);
    total += unitaire * l.quantite;
  });
  return total;
}

/**
 * Prépare la répartition d'une commande (toutes les lectures), et rend la fonction qui l'écrit.
 * À appeler dans la transaction, avant toute écriture.
 */
export async function preparerRepartition(tx: Transaction, refCommande: DocumentReference, auteurId: string) {
  const commande = (await tx.get(refCommande)).data();
  if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
  if (commande.repartition) return null; // déjà faite : jamais deux fois
  if (["annulee", "retournee"].includes(commande.statut)) {
    throw new HttpsError("failed-precondition", "Commande annulée ou retournée : rien à répartir.");
  }
  const livraison = (await tx.get(db.doc(`deliveries/${refCommande.id}`))).data();
  const pays = String(commande.pays || PAYS_DEFAUT);
  const f = await finances(tx, pays);
  const remise = Number(commande.remiseGrade ?? 0);
  const lignes = (commande.lignes ?? []) as Ligne[];

  // Encaissé = ce que paie le client + le complément pris sur le wallet (prix client trop bas).
  const complement = Number(commande.complementWallet ?? 0);
  // Payé par mobile money : on ne répartit jamais plus que le montant réellement déclaré et vérifié.
  const paiement = commande.paiement;
  if (paiement?.mode === "mobile_money" && paiement.statut !== "refuse" && Number(paiement.montant) < Number(commande.total)) {
    throw new HttpsError(
      "failed-precondition",
      `Le paiement déclaré (${paiement.montant} FCFA) est inférieur au total de la commande (${commande.total} FCFA) : répartition bloquée.`,
    );
  }
  const encaisse = Number(commande.total) + complement;
  const frais = Number(commande.fraisLivraison ?? 0);
  const commissionLivreur = livraison?.livreurId ? Math.min(Number(livraison.commission ?? 0), frais) : 0;
  // Déjà validée au siège avant que l'argent arrive : on retient la facture réelle, pas une estimation.
  const facture = Number.isInteger(commande.factureSiege?.montant) ? Number(commande.factureSiege.montant) : null;
  const estimation = facture ?? (await estimerValidation(tx, pays, remise, lignes, f.coefValidation));
  const reserve = facture ?? estimation + Math.ceil((estimation * f.margeSecuritePct) / 100);
  const avantCommission = encaisse - reserve - frais;
  const commissionPlateforme = Math.max(
    0,
    Math.min(f.commissionPlateformeFixe + Math.floor((Math.max(avantCommission, 0) * f.commissionPlateformePct) / 100), Math.max(avantCommission, 0)),
  );
  const benefice = avantCommission - commissionPlateforme;
  const partLivraisonPlateforme = frais - commissionLivreur;
  // Garde-fou : chaque franc encaissé a une destination, ni plus ni moins.
  if (reserve + commissionLivreur + partLivraisonPlateforme + commissionPlateforme + benefice !== encaisse) {
    throw new HttpsError("internal", "Répartition incohérente : opération annulée.");
  }

  const fboId = String(commande.fboId);
  const walletFbo = await lireWallet(tx, fboId);
  const idFbo = await identiteDe(tx, fboId);
  const livreurId = livraison?.livreurId ? String(livraison.livreurId) : null;
  const walletLivreur = livreurId ? await lireWallet(tx, livreurId) : null;
  const idLivreur = livreurId ? await identiteDe(tx, livreurId) : null;
  const numero = String(commande.titre || refCommande.id);

  return () => {
    const repartition = {
      encaisse,
      complementWallet: complement,
      reserveValidation: reserve,
      estimationSiege: estimation,
      fraisLivraison: frais,
      commissionLivreur,
      partLivraisonPlateforme,
      commissionPlateforme,
      benefice,
      livreurId,
      le: FieldValue.serverTimestamp(),
      par: auteurId,
    };
    tx.update(refCommande, {
      repartition,
      ...(facture !== null ? { regularisation: { lotId: commande.factureSiege.lotId, le: FieldValue.serverTimestamp() } } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    mouvementSysteme(tx, fboId, walletFbo, idFbo, {
      montant: benefice,
      type: benefice >= 0 ? "benefice" : "deficit",
      libelle: benefice >= 0 ? `Bénéfice ${numero}` : `Frais au-delà du prix client, ${numero}`,
      reference: refCommande.id,
      auteurId,
    });
    if (livreurId && walletLivreur && commissionLivreur > 0) {
      mouvementSysteme(tx, livreurId, walletLivreur, idLivreur, {
        montant: commissionLivreur,
        type: "commission",
        libelle: `Livraison ${numero}`,
        reference: refCommande.id,
        auteurId,
      });
    }
    const compte = db.doc(`comptesPlateforme/${pays}`);
    tx.set(
      compte,
      {
        pays,
        encaisse: FieldValue.increment(encaisse),
        ...(complement > 0 ? { complements: FieldValue.increment(-complement) } : {}),
        // Facture déjà payée au siège : rien à garder en réserve.
        reserveValidation: FieldValue.increment(facture !== null ? 0 : reserve),
        livraison: FieldValue.increment(partLivraisonPlateforme),
        commissions: FieldValue.increment(commissionPlateforme),
        majLe: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    tx.create(compte.collection("ecritures").doc(), {
      type: "repartition",
      commandeId: refCommande.id,
      fboId,
      ...repartition,
    });
  };
}

// ───────────────────────── Argent pris sur le wallet du distributeur ─────────────────────────

/** Ce que le siège devrait facturer (réserve) et la commission fixe de la plateforme. Lectures seules. */
export async function estimationSiege(tx: Transaction, pays: string, remise: number, lignes: Ligne[]) {
  const f = await finances(tx, pays);
  const estimation = await estimerValidation(tx, pays, remise, lignes, f.coefValidation);
  return { estimation, reserve: estimation + Math.ceil((estimation * f.margeSecuritePct) / 100), commissionFixe: f.commissionPlateformeFixe };
}

/**
 * Montant que le wallet du distributeur doit fournir pour une commande :
 * - validation sur l'ID : tout (réserve de validation + frais de validation), il n'y a pas de client ;
 * - livraison ou expédition : seulement si le prix du client ne couvre pas la validation, la livraison
 *   (quand elle n'est pas facturée au client) et la commission : c'est le complément.
 */
export async function besoinWallet(
  tx: Transaction,
  c: { mode: string; pays: string; remise: number; lignes: Ligne[]; prixClient: number; clientPaieLivraison: boolean; fraisEstime: number; fraisValidation: number },
) {
  const e = await estimationSiege(tx, c.pays, c.remise, c.lignes);
  if (c.mode === "validation") return { montant: e.reserve + c.fraisValidation, reserve: e.reserve, estimation: e.estimation };
  const seuil = e.reserve + (c.clientPaieLivraison ? 0 : c.fraisEstime) + e.commissionFixe;
  return { montant: Math.max(0, seuil - c.prixClient), reserve: e.reserve, estimation: e.estimation, seuil };
}

/**
 * Fait passer ce qui est pris sur le wallet de `ancien` à `nouveau` (création, modification,
 * annulation). Une hausse exige le solde disponible : jamais de dette ici. Lectures maintenant.
 */
export async function preparerMouvementWallet(
  tx: Transaction,
  uid: string,
  ancien: number,
  nouveau: number,
  m: { type: string; libelle: string; reference: string; manque: (montant: string) => string },
  auteurId: string,
) {
  const delta = nouveau - ancien;
  if (delta === 0) return () => {};
  const wallet = await lireWallet(tx, uid);
  const identite = await identiteDe(tx, uid);
  if (delta > 0 && wallet.solde < delta) {
    throw new HttpsError("failed-precondition", m.manque((delta - wallet.solde).toLocaleString("fr-FR").replace(/\u202f/g, " ")));
  }
  return () => {
    mouvementSysteme(tx, uid, wallet, identite, { montant: -delta, type: delta > 0 ? m.type : "remboursement", libelle: m.libelle, reference: m.reference, auteurId });
  };
}

// ───────────────────────── Paiement à la livraison ─────────────────────────

/**
 * Le livreur demande le paiement mobile money du client (QR code ou numéro du client).
 * Le montant est celui de la commande, jamais celui saisi par le livreur.
 */
export const demanderPaiementLivraison = onAppel("demanderPaiementLivraison", OPTIONS_APPEL, async (req) => {
  const uid = req.auth?.uid;
  if (!uid || req.auth?.token.role !== "livreur") throw new HttpsError("permission-denied", "Réservé aux livreurs.");
  const agregateur = paiementSimule() ? null : exigerAgregateur("Le paiement mobile n'est pas encore ouvert : encaissez en espèces.");
  return creerPaiementLivraison(uid, (req.data ?? {}) as Record<string, unknown>, agregateur);
});

/** Sans agrégateur : paiement simulé, réservé aux émulateurs. */
export async function creerPaiementLivraison(uid: string, d: Record<string, unknown>, agregateur: Agregateur | null) {
  const id = typeof d.id === "string" ? d.id.slice(0, 200) : "";
  const refPaiement = db.doc(`paiements/${id}`);
  if (!agregateur && !paiementSimule()) throw new HttpsError("unavailable", "Le paiement mobile n'est pas encore ouvert : encaissez en espèces.");
  const nouvelle = nouvelleReference();

  const p = await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(db.doc(`deliveries/${id}`))).data();
    if (!livraison || livraison.livreurId !== uid) throw new HttpsError("permission-denied", "Cette mission ne vous est pas assignée.");
    if (livraison.statut !== "en_livraison") throw new HttpsError("failed-precondition", "La livraison n'est pas en cours.");
    const commande = (await tx.get(db.doc(`orders/${id}`))).data()!;
    const existant = (await tx.get(refPaiement)).data();
    if (existant?.statut === "confirme") return { cree: false, statut: "confirme", montant: existant.montant, reference: existant.reference, operateur: "", numero: null };
    // Déjà payée autrement (paiement déclaré, wallet) : ne pas faire payer le client deux fois.
    if (["confirme", "a_verifier"].includes(commande.paiement?.statut)) throw new HttpsError("failed-precondition", "Cette commande a déjà un paiement.");
    const pays = String(commande.pays || PAYS_DEFAUT);
    const montant = Number(livraison.montantAEncaisser);
    const operateur = operateurDuPays(d.operateur, pays);
    const numero = d.numero ? numeroMobile(d.numero, pays) : null;
    // Paiement déjà ouvert, même montant : on rend le même lien, sinon le client pourrait payer deux fois.
    if (agregateur && existant?.statut === "en_attente" && existant.fournisseur === agregateur.nom && existant.montant === montant) {
      return { cree: false, statut: "en_attente", montant, reference: existant.reference, operateur, numero };
    }
    if (agregateur) creerIntention(tx, agregateur, nouvelle, { type: "livraison", cibleId: id, uid, montant, devise: exigerDevise(pays) });
    tx.set(refPaiement, {
      commandeId: id,
      livreurId: uid,
      fboId: commande.fboId,
      pays,
      montant,
      operateur,
      numero,
      reference: nouvelle,
      statut: "en_attente",
      fournisseur: agregateur?.nom ?? "simule",
      creeLe: FieldValue.serverTimestamp(),
    });
    return { cree: true, statut: "en_attente", montant, reference: nouvelle, operateur, numero };
  });
  const reponse = { statut: p.statut, montant: p.montant, reference: p.reference };
  if (p.statut === "confirme") return reponse;
  // Simulation : domaine réservé « .invalid », que personne ne peut acheter pour détourner un paiement.
  if (!agregateur) return { ...reponse, qr: `https://paiement-simule.invalid/${p.reference}` };
  const lien = p.cree
    ? await ouvrirPaiement(agregateur, p.reference, { description: "Commande FBO+", operateur: p.operateur, numero: p.numero })
    : await lienDe(p.reference);
  return { ...reponse, qr: lien };
}

/** Émulateurs uniquement : joue la confirmation du client (au lancement : notification de l'agrégateur). */
export const confirmerPaiementSimule = onAppel("confirmerPaiementSimule", OPTIONS_APPEL, async (req) => {
  const uid = req.auth?.uid;
  if (!paiementSimule()) throw new HttpsError("permission-denied", "Paiement simulé indisponible.");
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = typeof d.id === "string" ? d.id.slice(0, 200) : "";
  const ref = db.doc(`paiements/${id}`);
  return db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data();
    if (!p || p.livreurId !== uid) throw new HttpsError("not-found", "Paiement introuvable.");
    if (p.statut !== "en_attente") return { statut: p.statut };
    const commande = (await tx.get(db.doc(`orders/${id}`))).data();
    const statut = d.succes === true ? "confirme" : "echoue";
    tx.update(ref, { statut, termineLe: FieldValue.serverTimestamp() });
    if (statut === "confirme" && commande && (commande.statut !== "en_livraison" || commande.paiement?.statut === "confirme")) {
      inscrireRemboursement(tx, id, commande, p as { montant: number }, "Commande déjà payée ou terminée");
    } else if (statut === "confirme") {
      tx.update(db.doc(`orders/${id}`), {
        paiement: { mode: "mobile_money", statut, montant: p.montant, operateur: p.operateur, reference: p.reference },
      });
    }
    return { statut };
  });
});

/** L'administration confirme que le livreur a remis les espèces : la répartition se fait alors. */
export const confirmerRemiseEspeces = onAppel("confirmerRemiseEspeces", OPTIONS_APPEL, async (req) => {
  const uid = req.auth?.uid;
  if (!uid || !ROLES_CAISSE.includes(String(req.auth?.token.role))) {
    throw new HttpsError("permission-denied", "Action réservée au centre d'appel et à l'administration.");
  }
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = typeof d.id === "string" ? d.id.slice(0, 200) : "";
  const refCommande = db.doc(`orders/${id}`);
  const refLivraison = db.doc(`deliveries/${id}`);

  const resultat = await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(refLivraison)).data();
    if (!livraison) throw new HttpsError("not-found", "Livraison introuvable.");
    const commande = (await tx.get(refCommande)).data()!;
    exigerMemePays(req, commande.pays);
    exigerPasSoiMeme(uid, livraison.livreurId, commande.fboId);
    if (livraison.statut !== "livree" || livraison.encaissement !== "especes") {
      throw new HttpsError("failed-precondition", "Aucune espèce à remettre pour cette livraison.");
    }
    if (livraison.especesRemises === true) return "deja";
    const ecrire = await preparerRepartition(tx, refCommande, uid);
    tx.update(refLivraison, { especesRemises: true, especesRecuesPar: uid, especesRecuesLe: FieldValue.serverTimestamp() });
    ecrire?.();
    return "ok";
  });
  if (resultat === "ok") await journaliser("especes_remises", uid, id);
  return { statut: resultat };
});

// ───────────────────────── Régularisation au siège ─────────────────────────

/**
 * Validation d'un lot au siège, avec la facture réelle. Rend le surplus ou prélève le déficit, et
 * retient les prix facturés pour les prochaines commandes. Fait toutes les lectures et rend la fonction
 * qui écrit : le lot est marqué validé dans la même transaction, jamais l'un sans l'autre.
 */
export async function preparerRegularisation(
  tx: Transaction,
  lotId: string,
  lot: Record<string, unknown>,
  montantFacture: number,
  prixFactures: Record<string, number>,
  auteurId: string,
) {
  const pays = String(lot.pays || PAYS_DEFAUT);
  const fboId = String(lot.fboId);
  const ids = (lot.commandes as string[]) ?? [];

  const commandes = ids.length ? await tx.getAll(...ids.map((i) => db.doc(`orders/${i}`))) : [];
  // Ancien lot sans détail : on reprend les lignes des commandes, sinon toute la réserve serait rendue.
  const lignesLot = (lot.lignes as Array<Ligne & { commandeId: string }>) ?? [];
  const lignes = lignesLot.length
    ? lignesLot
    : commandes.flatMap((s) => ((s.data()?.lignes ?? []) as Ligne[]).map((l) => ({ ...l, commandeId: s.id })));
  let theoriqueTotal = 0;
  let theoriqueReparti = 0;
  let reserveRetenue = 0;
  const aRegulariser: DocumentReference[] = [];
  // Argent pas encore arrivé (espèces chez le livreur) : la part de facture attend dans la commande.
  const enAttente: { ref: DocumentReference; theorique: number }[] = [];
  let remiseLot = 0;
  const remises = new Map<string, number>();
  for (const snap of commandes) {
    const c = snap.data();
    if (!c) continue;
    const remise = Number(c.remiseGrade ?? 0);
    remiseLot = remise;
    remises.set(snap.id, remise);
    const theorique = lignes
      .filter((l) => l.commandeId === snap.id)
      .reduce((s, l) => s + Math.ceil(l.prixUnitaire * (1 - remise / 100)) * l.quantite, 0);
    theoriqueTotal += theorique;
    if (c.repartition && !c.regularisation) {
      theoriqueReparti += theorique;
      reserveRetenue += Number(c.repartition.reserveValidation ?? 0);
      aRegulariser.push(snap.ref);
    } else if (!c.repartition) {
      enAttente.push({ ref: snap.ref, theorique });
    }
  }
  const tarifs = (await tx.get(db.doc(`tarifsPays/${pays}`))).data() ?? {};
  const wallet = await lireWallet(tx, fboId);
  const identite = await identiteDe(tx, fboId);

  // Part de la facture qui revient aux commandes déjà réparties (un lot peut en mélanger).
  const factureAttribuable = theoriqueTotal > 0 ? Math.round((montantFacture * theoriqueReparti) / theoriqueTotal) : 0;
  const ecart = reserveRetenue - factureAttribuable;

  return {
    bilan: { ecart, reserveRetenue, factureAttribuable },
    ecrire: () => {
      if (aRegulariser.length > 0 && ecart !== 0) {
        mouvementSysteme(tx, fboId, wallet, identite, {
          montant: ecart,
          type: "regularisation",
          libelle: ecart > 0 ? `Surplus de validation rendu, lot ${lotId.slice(0, 6)}` : `Complément de validation, lot ${lotId.slice(0, 6)}`,
          reference: lotId,
          auteurId,
        });
      }
      // Chaque franc de la facture va à une commande : la dernière prend l'arrondi.
      let resteFacture = aRegulariser.length || enAttente.length ? montantFacture - factureAttribuable : 0;
      let resteTheorique = theoriqueTotal - theoriqueReparti;
      for (const a of enAttente) {
        const part = resteTheorique > 0 ? Math.round((resteFacture * a.theorique) / resteTheorique) : 0;
        resteFacture -= part;
        resteTheorique -= a.theorique;
        tx.update(a.ref, { factureSiege: { lotId, montant: part } });
      }
      for (const ref of aRegulariser) tx.update(ref, { regularisation: { lotId, le: FieldValue.serverTimestamp() } });
      const compte = db.doc(`comptesPlateforme/${pays}`);
      tx.set(
        compte,
        { pays, reserveValidation: FieldValue.increment(-reserveRetenue), payeSiege: FieldValue.increment(montantFacture), majLe: FieldValue.serverTimestamp() },
        { merge: true },
      );
      tx.create(compte.collection("ecritures").doc(), {
        type: "facture_siege", lotId, fboId, montantFacture, reserveRetenue, factureAttribuable, ecart, le: FieldValue.serverTimestamp(), par: auteurId,
      });
      // Apprentissage : prix réels par produit, sinon coefficient du pays (taxes, timbres).
      // Seulement les produits de ce lot, au grade de leur commande, et à un prix plausible :
      // une saisie ne peut pas fixer le prix d'autres produits pour tout le pays.
      const appris = new Map<string, { remise: number; produitId: string; prix: number }>();
      for (const l of lignes) {
        const prix = prixFactures[l.produitId];
        if (prix === undefined) continue;
        const remise = remises.get(l.commandeId) ?? remiseLot;
        if (!prixPlausible(prix, l.prixUnitaire * (1 - remise / 100))) continue;
        appris.set(cleePrix(pays, remise, l.produitId), { remise, produitId: l.produitId, prix });
      }
      for (const [cle, p] of appris) {
        tx.set(db.doc(`prixValidation/${cle}`), { pays, ...p, majLe: FieldValue.serverTimestamp(), lotId });
      }
      if (Object.keys(prixFactures).length === 0 && theoriqueTotal > 0) {
        const observe = montantFacture / theoriqueTotal;
        if (observe >= 0.8 && observe <= 1.5) {
          const ancien = Number(tarifs.coefValidation ?? 1);
          tx.set(db.doc(`tarifsPays/${pays}`), { coefValidation: Math.round((ancien * 0.5 + observe * 0.5) * 10000) / 10000 }, { merge: true });
        }
      }
    },
  };
}

export type BilanLot = { ecart: number; reserveRetenue: number; factureAttribuable: number };

/** Après la transaction : journal et message au distributeur. */
export async function annoncerRegularisation(lotId: string, fboId: string, montantFacture: number, bilan: BilanLot, auteurId: string) {
  await journaliser("regularisation_lot", auteurId, lotId, { montantFacture, ...bilan });
  if (bilan.ecart !== 0) {
    const montant = `${Math.abs(bilan.ecart).toLocaleString("fr-FR")} FCFA`;
    await notifier(
      fboId,
      bilan.ecart > 0 ? "Surplus de validation rendu" : "Complément de validation",
      bilan.ecart > 0
        ? `La facture du siège était inférieure à la réserve : ${montant} ont été ajoutés à votre wallet.`
        : `La facture du siège dépassait la réserve de ${montant}. Ce montant est prélevé sur votre wallet (ou sur vos prochains gains).`,
      "",
      `regul_${lotId}`,
    ).catch((e) => logger.warn("Notification de régularisation impossible", e));
  }
}
