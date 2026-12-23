import { CallableRequest, HttpsError } from "firebase-functions/v2/https";
import { exigerPhoto } from "./fichiers.js";
import { onAppel } from "./limites.js";
import { besoinWallet, preparerMouvementWallet, preparerRepartition } from "./repartition.js";
import { exigerDevise } from "./paiements.js";
import { notifier } from "./notifications.js";
import { inscrireRemboursement, payeParClient } from "./remboursements.js";
import { DocumentReference, FieldValue, Timestamp, Transaction } from "firebase-admin/firestore";
import { db, estPays, exigerConnexion, exigerMemePays, exigerPasSoiMeme, journaliser, OPTIONS_APPEL, PAYS_DEFAUT } from "./commun.js";

export const ENTREPOT_DEFAUT = "principal";

export const REMISES: Record<string, number> = {
  "Client Privilégié (CP)": 5,
  "Animateur Adjoint (AA)": 35,
  "Animateur (A)": 38,
  "Manager Adjoint (MA)": 43,
  "Manager (M)": 48,
};

const ROLES_PERSONNEL = ["operateur", "gestionnaire_stock", "admin", "super_admin"];
const ROLES_ADMIN = ["admin", "super_admin"];

interface LigneDemandee {
  produitId: string;
  quantite: number;
}

interface LigneCommande extends LigneDemandee {
  ref: string;
  nom: string;
  prixUnitaire: number;
  cc: number;
}

export function roleDe(req: CallableRequest<unknown>): string {
  return String(req.auth?.token.role ?? "");
}

export function exigerRole(req: CallableRequest<unknown>, roles: string[]): string {
  const uid = exigerConnexion(req);
  if (!roles.includes(roleDe(req))) {
    throw new HttpsError("permission-denied", "Action non autorisée pour ce rôle.");
  }
  return uid;
}

function lireLignes(valeur: unknown): LigneDemandee[] {
  if (!Array.isArray(valeur) || valeur.length === 0 || valeur.length > 100) {
    throw new HttpsError("invalid-argument", "La commande doit contenir entre 1 et 100 produits.");
  }
  const cumul = new Map<string, number>();
  for (const ligne of valeur as Record<string, unknown>[]) {
    const { produitId, quantite } = ligne;
    if (typeof produitId !== "string" || produitId.length === 0) {
      throw new HttpsError("invalid-argument", "Produit manquant.");
    }
    if (!Number.isInteger(quantite) || (quantite as number) < 1 || (quantite as number) > 1000) {
      throw new HttpsError("invalid-argument", "Quantité invalide.");
    }
    cumul.set(produitId, (cumul.get(produitId) ?? 0) + (quantite as number));
  }
  return [...cumul].map(([produitId, quantite]) => ({ produitId, quantite }));
}

function lireMontant(valeur: unknown): number {
  const montant = valeur ?? 0;
  if (!Number.isInteger(montant) || (montant as number) < 0) {
    throw new HttpsError("invalid-argument", "Montant invalide.");
  }
  return montant as number;
}

function texte(valeur: unknown, longueurMax = 300): string {
  return typeof valeur === "string" ? valeur.trim().slice(0, longueurMax) : "";
}

const TELEPHONE = /^\+?[0-9 ]{8,16}$/;

/** Un ID Forever contient au moins 6 chiffres ; tirets et espaces sont tolérés. */
function lireIdForever(valeur: unknown): string {
  const id = texte(valeur, 30);
  if (!/^[0-9][0-9 -]*$/.test(id) || id.replace(/\D/g, "").length < 6) {
    throw new HttpsError("invalid-argument", "ID Forever invalide.");
  }
  return id;
}

interface Beneficiaire {
  type: "moi" | "filleul";
  nom: string;
  prenom: string;
  idForever: string;
}

/** La commande est toujours validée sur un ID Forever : celui du distributeur ou de son filleul. */
function lireBeneficiaire(d: Record<string, unknown>, profil: FirebaseFirestore.DocumentData | undefined): Beneficiaire {
  if (d.pourQui === "filleul") {
    const nom = texte(d.filleulNom, 60);
    const prenom = texte(d.filleulPrenom, 60);
    if (!nom || !prenom) throw new HttpsError("invalid-argument", "Nom et prénom du filleul obligatoires.");
    return { type: "filleul", nom, prenom, idForever: lireIdForever(d.filleulId) };
  }
  if (d.pourQui !== "moi") throw new HttpsError("invalid-argument", "Indiquez pour qui est la commande.");

  const idForever = texte(profil?.idDistributeur, 30);
  if (!idForever) {
    throw new HttpsError("failed-precondition", "Renseignez votre ID Forever dans votre profil avant de commander.");
  }
  return {
    type: "moi",
    nom: texte(profil?.nom, 60),
    prenom: texte(profil?.prenom, 60),
    idForever,
  };
}

/** Les coordonnées du client ne sont demandées que pour une livraison. */
async function lireClientLivraison(tx: Transaction, d: Record<string, unknown>, uid: string) {
  const nom = texte(d.clientNom, 120);
  const telephone = texte(d.clientTelephone, 20);
  const telephone2 = texte(d.clientTelephone2, 20);
  const quartier = texte(d.clientQuartier, 120);
  if (!nom) throw new HttpsError("invalid-argument", "Nom et prénom du client obligatoires.");
  if (!TELEPHONE.test(telephone)) throw new HttpsError("invalid-argument", "Téléphone du client invalide.");
  if (telephone2 && !TELEPHONE.test(telephone2)) {
    throw new HttpsError("invalid-argument", "Deuxième téléphone du client invalide.");
  }
  if (!quartier) throw new HttpsError("invalid-argument", "Quartier du client obligatoire.");

  // Une fiche client choisie dans le carnet doit appartenir au distributeur.
  const clientId = texte(d.clientId, 128) || null;
  if (clientId) {
    const fiche = (await tx.get(db.doc(`customers/${clientId}`))).data();
    if (!fiche || fiche.ownerId !== uid) {
      throw new HttpsError("permission-denied", "Ce client ne vous appartient pas.");
    }
  }
  return { id: clientId as string | null, nom, telephone, telephone2, quartier, adresse: texte(d.adresse) };
}

type Mode = "livraison" | "validation" | "expedition";

/**
 * Zone de livraison facultative (commune, quartier) : son tarif remplace celui du pays.
 * Ex. Ouagadougou 2 000 FCFA partout ; Abidjan de 3 000 à 5 000 selon la commune.
 */
async function lireZone(tx: Transaction, d: Record<string, unknown>, pays: string) {
  const zoneId = texte(d.zoneId, 128);
  if (!zoneId) return null;
  const zone = (await tx.get(db.doc(`zonesLivraison/${zoneId}`))).data();
  if (!zone || zone.actif !== true || zone.pays !== pays) {
    throw new HttpsError("invalid-argument", "Zone de livraison inconnue pour ce pays.");
  }
  return { id: zoneId, nom: String(zone.nom), frais: Number(zone.frais ?? 0) };
}

function lireMode(valeur: unknown): Mode {
  if (valeur === "livraison" || valeur === "validation" || valeur === "expedition") return valeur;
  throw new HttpsError("invalid-argument", "Choisissez livraison, validation ou expédition.");
}

/**
 * Expédition vers une autre ville : la ville vient de la liste tenue par l'administration du pays,
 * qui fixe aussi ses frais. Le distributeur donne le destinataire et, s'il la connaît, la compagnie
 * de transport ; sinon celui qui expédie la choisit.
 */
async function lireExpedition(tx: Transaction, d: Record<string, unknown>, pays: string) {
  // Le distributeur écrit la ville, la province ou le village ; une ville de la liste reste possible.
  const villeId = texte(d.villeExpeditionId, 128);
  let ville: { ville: string; frais: number } | null = null;
  if (villeId) {
    const v = (await tx.get(db.doc(`villesExpedition/${villeId}`))).data();
    if (!v || v.actif !== true || v.pays !== pays) {
      throw new HttpsError("invalid-argument", "Ville d'expédition inconnue pour ce pays.");
    }
    ville = { ville: String(v.ville), frais: Number(v.frais ?? 0) };
  } else {
    const saisie = texte(d.villeExpedition, 120);
    if (!saisie) throw new HttpsError("invalid-argument", "Indiquez la ville, la province ou le village de destination.");
    ville = { ville: saisie, frais: 0 };
  }
  const gare = texte(d.gare, 200) || texte(d.adresse);
  const nom = texte(d.destinataireNom, 120);
  const telephone = texte(d.destinataireTelephone, 20);
  const telephone2 = texte(d.destinataireTelephone2, 20);
  if (!nom) throw new HttpsError("invalid-argument", "Nom et prénom du destinataire obligatoires.");
  if (!TELEPHONE.test(telephone)) throw new HttpsError("invalid-argument", "Téléphone du destinataire invalide.");
  if (telephone2 && !TELEPHONE.test(telephone2)) {
    throw new HttpsError("invalid-argument", "Deuxième téléphone du destinataire invalide.");
  }
  return {
    expedition: {
      villeId: villeId || null,
      ville: ville.ville,
      gare,
      compagnie: texte(d.compagnie, 80),
      frais: ville.frais,
      numeroColis: "",
    },
    destinataire: { id: null, nom, telephone, telephone2, quartier: "", adresse: gare },
  };
}

/** Les prix viennent toujours de products : ceux envoyés par un client sont ignorés. */
async function lignesAuPrixOfficiel(tx: Transaction, demandes: LigneDemandee[]): Promise<LigneCommande[]> {
  const refs = demandes.map((d) => db.doc(`products/${d.produitId}`));
  const docs = await tx.getAll(...refs);
  return docs.map((doc, i) => {
    const produit = doc.data();
    if (!produit || produit.actif !== true) {
      throw new HttpsError("failed-precondition", `Produit indisponible : ${demandes[i].produitId}.`);
    }
    return {
      produitId: doc.id,
      quantite: demandes[i].quantite,
      ref: String(produit.reference ?? doc.id),
      nom: String(produit.nom),
      prixUnitaire: Number(produit.prix),
      cc: Number(produit.cc ?? 0),
    };
  });
}

/**
 * Montants d'une commande.
 * - Livraison et expédition : le client paie le prix public, moins la réduction éventuelle, plus les frais.
 * - Validation sur l'ID : pas de client à livrer ni de réduction ; le distributeur paie le prix de
 *   validation (prix public moins la remise de son grade) plus les frais de validation.
 */
function calculerMontants(
  lignes: LigneCommande[],
  remiseGrade: number,
  reductionDemandee: number,
  frais: number,
  mode?: string,
  clientPaieLivraison = true,
) {
  const sousTotal = lignes.reduce((s, l) => s + l.prixUnitaire * l.quantite, 0);
  const margeBrute = Math.floor((sousTotal * remiseGrade) / 100);
  const validation = mode === "validation";
  const reduction = validation ? 0 : reductionDemandee;
  // Prix du client libre (au-dessus ou au-dessous du prix public) ; trop bas, le wallet complète.
  if (reduction > sousTotal) throw new HttpsError("invalid-argument", "Prix du client invalide.");
  const prixValidation = sousTotal - margeBrute;
  // Livraison non facturée au client : les frais restent dus, ils sont pris sur le bénéfice.
  const fraisClient = validation || clientPaieLivraison ? frais : 0;
  return {
    sousTotal,
    reduction,
    prixValidation,
    // Ce que le distributeur a annoncé : le client paie ce prix pour les produits.
    prixClient: validation ? prixValidation : sousTotal - reduction,
    clientPaieLivraison: validation ? true : clientPaieLivraison,
    fraisLivraison: frais,
    total: (validation ? prixValidation : sousTotal - reduction) + fraisClient,
    ccTotal: Math.round(lignes.reduce((s, l) => s + l.cc * l.quantite, 0) * 1000) / 1000,
    remiseGrade,
    beneficeFbo: margeBrute - reduction - (frais - fraisClient),
  };
}

/**
 * Réduction accordée au client : le distributeur indique le prix que paie le client
 * (« prixClient ») ; l'ancienne saisie d'une réduction reste acceptée.
 */
function reductionDemandee(d: Record<string, unknown>, lignes: LigneCommande[]): number {
  if (d.prixClient === undefined || d.prixClient === null || d.prixClient === "") {
    // Réduction négative : prix du client au-dessus du prix public (permis).
    const r = d.reduction ?? 0;
    if (!Number.isInteger(r) || Math.abs(r as number) > 100_000_000) throw new HttpsError("invalid-argument", "Montant invalide.");
    return r as number;
  }
  // Plus de 100 millions : faute de frappe certaine, refusée.
  if (Number(d.prixClient) > 100_000_000) throw new HttpsError("invalid-argument", "Prix du client invalide.");
  const sousTotal = lignes.reduce((s, l) => s + l.prixUnitaire * l.quantite, 0);
  return sousTotal - lireMontant(d.prixClient);
}

function clientPaieLivraison(d: Record<string, unknown>, parDefaut = true): boolean {
  return typeof d.clientPaieLivraison === "boolean" ? d.clientPaieLivraison : parDefaut;
}

/**
 * Déplace `quantite` du disponible vers le réservé (ou l'inverse si négatif).
 * Toutes les lectures doivent précéder les écritures dans une transaction : d'où les deux temps.
 */
async function preparerReservations(tx: Transaction, entrepot: string, ecarts: Map<string, number>) {
  const ids = [...ecarts.keys()].filter((id) => ecarts.get(id) !== 0);
  const docs = ids.length ? await tx.getAll(...ids.map((id) => db.doc(`stock/${entrepot}_${id}`))) : [];

  docs.forEach((doc, i) => {
    const ecart = ecarts.get(ids[i])!;
    if (ecart > 0 && Number(doc.data()?.disponible ?? 0) < ecart) {
      throw new HttpsError("failed-precondition", `Stock insuffisant pour le produit ${ids[i]}.`);
    }
  });

  return (auteurId: string, commandeId: string) => {
    docs.forEach((doc, i) => {
      const ecart = ecarts.get(ids[i])!;
      tx.set(
        doc.ref,
        {
          entrepotId: entrepot,
          produitId: ids[i],
          disponible: FieldValue.increment(-ecart),
          reserve: FieldValue.increment(ecart),
        },
        { merge: true },
      );
      tx.create(db.collection("stockMovements").doc(), {
        type: ecart > 0 ? "reservation" : "retour",
        entrepotId: entrepot,
        produitId: ids[i],
        quantite: Math.abs(ecart),
        commandeId,
        auteurId,
        date: FieldValue.serverTimestamp(),
      });
    });
  };
}

/** Espèces des clients qu'un livreur peut garder avant de les remettre : au-delà, plus de nouvelle mission. */
export const plafondEspeces = (tarifs: FirebaseFirestore.DocumentData | undefined) => Number(tarifs?.plafondEspeces ?? 200_000);

/**
 * Ce qu'il a encaissé en main propre et pas encore remis, plus les paiements mobiles qu'il a déclarés
 * lui-même et que personne n'a encore vérifiés : sinon de fausses références cacheraient des espèces gardées.
 */
export const argentAControler = (livraisons: FirebaseFirestore.DocumentData[]) =>
  livraisons.reduce(
    (s, l) => s + (l.especesRemises === false ? Number(l.montantEncaisse ?? 0) : l.mobileAVerifier === true ? Number(l.montantAEncaisser ?? 0) : 0),
    0,
  );

/** Mission pas finie, argent ou produits encore entre les mains du livreur. */
export const livraisonNonSoldee = (l: FirebaseFirestore.DocumentData) =>
  ["assignee", "en_livraison"].includes(l.statut) || l.especesRemises === false || l.mobileAVerifier === true || l.retourRecu === false;

/**
 * Frais de livraison et commission du livreur : chaque pays a les siens (tarifsPays/{pays}).
 * Les anciens tarifs communs (parametres/tarifs) servent tant qu'un pays n'a pas réglé les siens.
 */
async function tarifsDuPays(tx: Transaction, pays: string) {
  const [propres, communs] = await tx.getAll(
    db.doc(`tarifsPays/${pays || PAYS_DEFAUT}`),
    db.doc("parametres/tarifs"),
  );
  const t = propres.exists ? propres.data()! : communs.data() ?? {};
  const fraisLivraison = Number(t.fraisLivraison ?? 0);
  return {
    fraisLivraison,
    // Fourchette de livraison du pays (Burkina 1 000 à 2 000, Côte d'Ivoire 2 000 à 5 000).
    fraisMin: Number(t.fraisMin ?? fraisLivraison),
    fraisMax: Number(t.fraisMax ?? fraisLivraison),
    commissionLivreur: Number(t.commissionLivreur ?? 0),
    // Frais d'une validation sur l'ID (traitement au siège), 2 000 FCFA par défaut.
    fraisValidation: Number(t.fraisValidation ?? 2000),
    plafondEspeces: plafondEspeces(t),
  };
}

const PALIER_FRAIS = 500;

/**
 * Frais de livraison choisis à la commande (proche ou plus reculé) : ils doivent rester dans la
 * fourchette du pays, par paliers de 500 FCFA. Sans choix, le tarif de base du pays s'applique.
 */
function fraisDansFourchette(valeur: unknown, t: { fraisLivraison: number; fraisMin: number; fraisMax: number }) {
  if (valeur === undefined || valeur === null || valeur === "" || t.fraisMin === t.fraisMax) {
    return Math.min(Math.max(t.fraisLivraison, t.fraisMin), t.fraisMax);
  }
  const frais = Number(valeur);
  if (!Number.isInteger(frais) || frais < t.fraisMin || frais > t.fraisMax || frais % PALIER_FRAIS !== 0) {
    throw new HttpsError(
      "invalid-argument",
      `Frais de livraison entre ${t.fraisMin} et ${t.fraisMax} FCFA, par paliers de ${PALIER_FRAIS}.`,
    );
  }
  return frais;
}

/**
 * Un pays peut avoir plusieurs entrepôts : la commande part du premier (par ordre de priorité,
 * puis de nom) qui a tout le stock demandé. Sinon, le premier entrepôt signalera le manque.
 */
async function choisirEntrepot(tx: Transaction, pays: string, demandes: LigneDemandee[]) {
  const entrepots = (
    await tx.get(db.collection("warehouses").where("pays", "==", pays).where("actif", "==", true))
  ).docs.sort(
    (a, b) =>
      Number(a.data().priorite ?? 100) - Number(b.data().priorite ?? 100) ||
      String(a.data().nom ?? a.id).localeCompare(String(b.data().nom ?? b.id)),
  );
  if (entrepots.length === 0) {
    throw new HttpsError("failed-precondition", `Les commandes ne sont pas encore ouvertes pour : ${pays}.`);
  }
  if (entrepots.length === 1) return entrepots[0].id;

  for (const entrepot of entrepots) {
    const stocks = await tx.getAll(...demandes.map((l) => db.doc(`stock/${entrepot.id}_${l.produitId}`)));
    if (stocks.every((s, i) => Number(s.data()?.disponible ?? 0) >= demandes[i].quantite)) return entrepot.id;
  }
  return entrepots[0].id;
}

const etapeHistorique = (statut: string, auteurId: string) => ({
  statut,
  auteurId,
  date: Timestamp.now(),
});

export const creerCommande = onAppel("creerCommande", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["fbo"]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const demandes = lireLignes(d.lignes);
  const cle = texte(d.cleIdempotence, 64);
  if (!/^[\w-]{8,64}$/.test(cle)) {
    throw new HttpsError("invalid-argument", "Clé d'idempotence invalide.");
  }

  // Une nouvelle tentative après une coupure réseau ne doit pas créer une seconde commande.
  const ref = db.doc(`orders/${uid}_${cle}`);

  const resultat = await db.runTransaction(async (tx) => {
    const existante = await tx.get(ref);
    if (existante.exists) return { id: ref.id, total: existante.data()!.total as number, cree: false };

    const profil = (await tx.get(db.doc(`users/${uid}`))).data();
    // Numéro de commande unique et suivi pour toute l'organisation : N° 1, N° 2…
    const refCompteur = db.doc("compteurs/commandes");
    const numero = Number((await tx.get(refCompteur)).data()?.dernier ?? 0) + 1;

    if (!estPays(d.pays)) throw new HttpsError("invalid-argument", "Choisissez le pays de la commande.");
    const pays = d.pays;
    exigerDevise(pays, `Les commandes ne sont pas encore ouvertes pour : ${pays}.`);
    const tarifs = await tarifsDuPays(tx, pays);
    const entrepotId = await choisirEntrepot(tx, pays, demandes);
    const mode = lireMode(d.mode);
    const beneficiaire = lireBeneficiaire(d, profil);
    const client = mode === "livraison" ? await lireClientLivraison(tx, d, uid) : null;
    // Carnet de clients : retrouve la fiche par le téléphone, ou en prépare une nouvelle.
    let nouvelleFiche: FirebaseFirestore.DocumentReference | null = null;
    if (client && !client.id) {
      const existantes = await tx.get(
        db.collection("customers").where("ownerId", "==", uid).where("telephone", "==", client.telephone).limit(1),
      );
      if (existantes.empty) nouvelleFiche = db.collection("customers").doc();
      client.id = existantes.empty ? nouvelleFiche!.id : existantes.docs[0].id;
    }
    const zone = mode === "livraison" ? await lireZone(tx, d, pays) : null;
    const envoi = mode === "expedition" ? await lireExpedition(tx, d, pays) : null;
    // Livraison : les frais sont fixés par l'administration selon le lieu, à la confirmation.
    // Le distributeur et le livreur ne les choisissent jamais.
    // Expédition vers une ville saisie : frais fixés aussi par l'administration.
    const fraisAFixer = (mode === "livraison" && !zone) || (mode === "expedition" && !envoi?.expedition.villeId);
    const frais =
      mode === "livraison" ? (zone?.frais ?? 0)
      : mode === "validation" ? tarifs.fraisValidation
      : (envoi?.expedition.frais ?? 0);

    const lignes = await lignesAuPrixOfficiel(tx, demandes);
    const montants = calculerMontants(
      lignes,
      REMISES[String(profil?.grade)] ?? REMISES["Client Privilégié (CP)"],
      reductionDemandee(d, lignes),
      frais,
      mode,
      clientPaieLivraison(d),
    );

    // Argent pris sur le wallet : toute la validation, ou le complément d'un prix client trop bas.
    const fraisEstime = mode === "validation" ? 0 : (zone?.frais ?? envoi?.expedition.frais ?? 0) || tarifs.fraisMax;
    const besoin = await besoinWallet(tx, {
      mode, pays, remise: montants.remiseGrade, lignes, prixClient: montants.prixClient,
      clientPaieLivraison: montants.clientPaieLivraison, fraisEstime, fraisValidation: frais,
    });
    const prendre = await preparerMouvementWallet(tx, uid, 0, besoin.montant, {
      type: mode === "validation" ? "validation" : "complement",
      libelle: mode === "validation" ? `Validation N° ${numero}` : `Complément de prix, commande N° ${numero}`,
      reference: ref.id,
      manque: (m) =>
        mode === "validation"
          ? `Solde du wallet insuffisant : rechargez au moins ${m} FCFA pour cette validation.`
          : `Le prix du client ne couvre pas la validation, la livraison et la commission : rechargez au moins ${m} FCFA, ou augmentez le prix.`,
    }, uid);

    const ecarts = new Map(lignes.map((l) => [l.produitId, l.quantite]));
    const reserver = await preparerReservations(tx, entrepotId, ecarts);
    reserver(uid, ref.id);
    prendre();
    const paye = argentWallet(mode, besoin, frais, uid);
    comptesWallet(tx, pays, mode, besoin.montant, besoin.reserve, frais, 1);
    if (nouvelleFiche && client) {
      tx.create(nouvelleFiche, {
        ownerId: uid,
        nom: client.nom,
        telephone: client.telephone,
        adresse: [client.quartier, client.adresse].filter(Boolean).join(", "),
        notes: "",
        creeeParCommande: true,
      });
    }

    tx.set(refCompteur, { dernier: numero }, { merge: true });
    tx.create(ref, {
      pays,
      fboId: uid,
      numero,
      titre: `N° ${numero}`,
      // Note du distributeur pour le centre d'appel et le livreur (horaires, consignes…).
      note: texte(d.note, 500),
      mode,
      beneficiaire,
      fraisAFixer,
      // En expédition, « client » désigne le destinataire du colis.
      client: client ?? envoi?.destinataire ?? null,
      zone: zone ? { id: zone.id, nom: zone.nom } : null,
      expedition: envoi?.expedition ?? null,
      adresse: client
        ? [client.quartier, client.adresse].filter(Boolean).join(", ")
        : envoi
          ? [envoi.expedition.ville, envoi.destinataire.adresse].filter(Boolean).join(", ")
          : "",
      lignes,
      ...montants,
      ...(paye ?? {}),
      entrepotId,
      statut: "nouvelle",
      historiqueStatuts: [etapeHistorique("nouvelle", uid)],
      livreurId: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { id: ref.id, total: paye?.total ?? montants.total, cree: true };
  });

  if (resultat.cree) await journaliser("commande_creee", uid, resultat.id, { total: resultat.total });
  return { id: resultat.id, total: resultat.total };
});

/** Modifie dans la transaction : prix recalculés, stock ajusté, différence prise ou rendue sur le wallet. */
async function executerModification(
  tx: Transaction,
  ref: DocumentReference,
  commande: FirebaseFirestore.DocumentData,
  uid: string,
  demandes: LigneDemandee[],
  d: Record<string, unknown>,
) {
  exigerPasValideeAuSiege(commande);
  exigerEtape(commande, STATUTS_MODIFIABLES);
  exigerTotalNonVerrouille(commande);
  const lignes = await lignesAuPrixOfficiel(tx, demandes);
  const montants = calculerMontants(
    lignes,
    commande.remiseGrade,
    commande.mode === "validation" ? 0 : reductionDemandee(d, lignes),
    commande.fraisLivraison,
    commande.mode,
    clientPaieLivraison(d, commande.clientPaieLivraison !== false),
  );
  const tarifs = await tarifsDuPays(tx, commande.pays);
  const fraisValidation = Number(commande.repartition?.fraisValidation ?? commande.fraisLivraison ?? 0);
  const besoin = await besoinWallet(tx, {
    mode: commande.mode, pays: commande.pays || PAYS_DEFAUT, remise: commande.remiseGrade, lignes,
    prixClient: montants.prixClient, clientPaieLivraison: montants.clientPaieLivraison,
    fraisEstime: commande.fraisAFixer ? tarifs.fraisMax : Number(commande.fraisLivraison ?? 0),
    fraisValidation,
  });
  const ancien = prisSurWallet(commande);
  const ajuster = await preparerMouvementWallet(tx, String(commande.fboId), ancien, besoin.montant, {
    type: commande.mode === "validation" ? "validation" : "complement",
    libelle: `Commande modifiée, ${commande.titre ?? ""}`.trim(),
    reference: ref.id,
    manque: (m) => `Solde du wallet insuffisant : il faut ${m} FCFA de plus pour cette modification.`,
  }, uid);

  const ecarts = new Map<string, number>();
  for (const l of commande.lignes as LigneCommande[]) ecarts.set(l.produitId, -l.quantite);
  for (const l of lignes) ecarts.set(l.produitId, (ecarts.get(l.produitId) ?? 0) + l.quantite);
  const reserver = await preparerReservations(tx, commande.entrepotId, ecarts);
  reserver(uid, ref.id);
  ajuster();
  if (commande.mode === "validation") {
    comptesWallet(tx, commande.pays, "validation", ancien, Number(commande.repartition?.reserveValidation ?? 0), fraisValidation, -1);
  } else {
    comptesWallet(tx, commande.pays, commande.mode, ancien, 0, 0, -1);
  }
  comptesWallet(tx, commande.pays, commande.mode, besoin.montant, besoin.reserve, fraisValidation, 1);
  tx.update(ref, {
    lignes,
    ...montants,
    ...argentWallet(commande.mode, besoin, fraisValidation, uid),
    adresse: d.adresse === undefined ? commande.adresse : texte(d.adresse),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export const modifierCommande = onAppel("modifierCommande", OPTIONS_APPEL, async (req) => {
  const uid = exigerConnexion(req);
  const role = roleDe(req);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const demandes = lireLignes(d.lignes);
  const ref = db.doc(`orders/${id}`);

  const demande = await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");

    const estProprietaire = role === "fbo" && commande.fboId === uid;
    const estCentreAppel = ["operateur", ...ROLES_ADMIN].includes(role);
    if (!estProprietaire && !estCentreAppel) {
      throw new HttpsError("permission-denied", "Cette commande ne vous appartient pas.");
    }
    if (!estProprietaire) exigerMemePays(req, commande.pays);
    exigerPasValideeAuSiege(commande);

    // Validation payée par le wallet : le distributeur demande, l'administration décide.
    if (estProprietaire && commande.mode === "validation") {
      if (!STATUTS_MODIFIABLES.includes(commande.statut)) {
        throw new HttpsError("failed-precondition", "Cette validation ne peut plus être modifiée.");
      }
      tx.update(ref, {
        demande: { type: "modification", lignes: demandes, statut: "en_attente", motif: texte(d.motif), le: Timestamp.now(), par: uid },
      });
      return true;
    }
    const statuts = estCentreAppel ? ["nouvelle", "confirmee"] : ["nouvelle"];
    if (!statuts.includes(commande.statut)) {
      throw new HttpsError("failed-precondition", "Cette commande ne peut plus être modifiée.");
    }
    await executerModification(tx, ref, commande, uid, demandes, d);
    return false;
  });

  await journaliser(demande ? "modification_demandee" : "commande_modifiee", uid, id);
  return { id, demande };
});

/** L'administration accepte ou refuse la demande d'annulation ou de modification d'un distributeur. */
export const deciderDemande = onAppel("deciderDemande", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["operateur", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const accepter = d.accepter === true;
  const motif = texte(d.motif);
  const ref = db.doc(`orders/${id}`);

  const resultat = await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    exigerPasSoiMeme(uid, commande.fboId);
    const demande = commande.demande;
    if (!demande || demande.statut !== "en_attente") throw new HttpsError("failed-precondition", "Aucune demande en attente.");
    if (!accepter) {
      if (!motif) throw new HttpsError("invalid-argument", "Indiquez le motif du refus.");
      tx.update(ref, { "demande.statut": "refusee", "demande.reponse": motif, "demande.decidePar": uid, updatedAt: FieldValue.serverTimestamp() });
      return { type: demande.type, statut: "refusee", fboId: commande.fboId };
    }
    if (demande.type === "annulation") {
      await executerAnnulation(tx, ref, commande, uid, demande.motif || "Demande du distributeur");
    } else {
      await executerModification(tx, ref, commande, uid, demande.lignes as LigneDemandee[], {});
    }
    tx.update(ref, { "demande.statut": "acceptee", "demande.decidePar": uid });
    return { type: demande.type, statut: "acceptee", fboId: commande.fboId };
  });

  await journaliser(`demande_${resultat.type}_${resultat.statut}`, uid, id, motif ? { motif } : {});
  await notifier(
    String(resultat.fboId),
    resultat.statut === "acceptee" ? "Demande acceptée" : "Demande refusée",
    resultat.type === "annulation"
      ? resultat.statut === "acceptee" ? "Votre validation est annulée et remboursée dans votre wallet." : `Annulation refusée : ${motif}`
      : resultat.statut === "acceptee" ? "Votre validation a été modifiée ; le wallet est ajusté." : `Modification refusée : ${motif}`,
    id,
    `demande_${Date.now()}`,
  ).catch(() => {});
  return { statut: resultat.statut };
});

/**
 * Frais de transport fixés ou corrigés par le centre. Quand le distributeur les prend à sa charge, la
 * différence avec ce qui a été réservé à la commande est prise (ou rendue) sur son wallet tout de suite :
 * sinon des frais plus élevés que prévu deviendraient une dette, le colis déjà parti.
 */
async function preparerFrais(tx: Transaction, ref: DocumentReference, commande: FirebaseFirestore.DocumentData, frais: number, uid: string) {
  const montants = calculerMontants(commande.lignes, commande.remiseGrade, commande.reduction, frais, commande.mode, commande.clientPaieLivraison !== false);
  const champs = { ...montants, fraisAFixer: false, ...(commande.mode === "expedition" ? { "expedition.frais": frais } : {}) };
  if (montants.clientPaieLivraison) return { champs, ecrire: () => {} };
  const besoin = await besoinWallet(tx, {
    mode: commande.mode, pays: commande.pays || PAYS_DEFAUT, remise: commande.remiseGrade, lignes: commande.lignes,
    prixClient: montants.prixClient, clientPaieLivraison: false, fraisEstime: frais, fraisValidation: 0,
  });
  const ancien = prisSurWallet(commande);
  const ajuster = await preparerMouvementWallet(tx, String(commande.fboId), ancien, besoin.montant, {
    type: "complement",
    libelle: `Frais de transport fixés, ${commande.titre ?? ""}`.trim(),
    reference: ref.id,
    manque: (m) => `Le distributeur paie le transport, mais il lui manque ${m} FCFA dans son wallet : demandez-lui de le recharger.`,
  }, uid);
  return {
    champs: { ...champs, complementWallet: besoin.montant },
    ecrire: () => {
      ajuster();
      comptesWallet(tx, commande.pays, commande.mode, besoin.montant - ancien, 0, 0, 1);
    },
  };
}

/** Champs d'une commande liés au wallet du distributeur. */
function argentWallet(mode: string, besoin: { montant: number; reserve: number; estimation: number }, fraisValidation: number, uid: string) {
  if (mode !== "validation") return { complementWallet: besoin.montant };
  return {
    total: besoin.montant,
    paiement: { mode: "wallet", statut: "confirme", montant: besoin.montant },
    repartition: {
      encaisse: besoin.montant,
      reserveValidation: besoin.reserve,
      estimationSiege: besoin.estimation,
      fraisLivraison: 0,
      fraisValidation,
      commissionLivreur: 0,
      partLivraisonPlateforme: 0,
      commissionPlateforme: fraisValidation,
      benefice: 0,
      livreurId: null,
      le: FieldValue.serverTimestamp(),
      par: uid,
    },
  };
}

/** Comptes de la plateforme : `sens` vaut 1 (argent pris) ou -1 (rendu). */
function comptesWallet(tx: Transaction, pays: string, mode: string, montant: number, reserve: number, fraisValidation: number, sens: 1 | -1) {
  if (montant === 0) return;
  const champs =
    mode === "validation"
      ? { encaisse: sens * montant, reserveValidation: sens * reserve, commissions: sens * fraisValidation }
      : { complements: sens * montant };
  tx.set(
    db.doc(`comptesPlateforme/${pays || PAYS_DEFAUT}`),
    { pays: pays || PAYS_DEFAUT, ...Object.fromEntries(Object.entries(champs).map(([k, v]) => [k, FieldValue.increment(v)])), majLe: FieldValue.serverTimestamp() },
    { merge: true },
  );
}

/** Argent déjà pris sur le wallet pour cette commande. */
const prisSurWallet = (c: FirebaseFirestore.DocumentData) =>
  c.paiement?.mode === "wallet" ? Number(c.paiement.montant ?? 0) : Number(c.complementWallet ?? 0);

/** Validée au siège : plus rien ne s'annule, ne se modifie ni ne se rembourse. */
function exigerPasValideeAuSiege(c: FirebaseFirestore.DocumentData) {
  if (c.valideeAuSiege || c.regularisation) {
    throw new HttpsError("failed-precondition", "Déjà validée au siège : elle ne peut plus être annulée, modifiée ni remboursée.");
  }
}

/** Étapes où le produit est encore dans l'entrepôt : après, ou une fois annulée, plus rien ne se rend. */
const STATUTS_MODIFIABLES = ["nouvelle", "confirmee", "en_preparation", "prete"];
const STATUTS_ANNULABLES_CENTRE = [...STATUTS_MODIFIABLES, "assignee"];

/**
 * Vérifiée ici, au moment où l'argent bouge, et pas seulement par l'appelant : une demande peut être
 * acceptée longtemps après, quand la commande est déjà annulée (remboursée) ou sortie de l'entrepôt.
 */
function exigerEtape(c: FirebaseFirestore.DocumentData, etapes: string[]) {
  if (!etapes.includes(c.statut) || c.rembourse) {
    throw new HttpsError("failed-precondition", "Cette commande est déjà annulée ou terminée : elle ne peut plus changer.");
  }
}

/** Une demande du distributeur attend une réponse : la commande ne se termine pas avant. */
function exigerSansDemande(c: FirebaseFirestore.DocumentData) {
  if (c.demande?.statut === "en_attente") {
    throw new HttpsError("failed-precondition", "Le distributeur a fait une demande sur cette commande : acceptez-la ou refusez-la d'abord.");
  }
}

/**
 * Paiement mobile money déclaré ou confirmé : le montant payé est figé, le total ne bouge plus.
 * Sinon on pourrait déclarer X puis monter le prix, et la répartition créditerait de l'argent jamais reçu.
 */
function exigerTotalNonVerrouille(c: FirebaseFirestore.DocumentData) {
  if (c.paiement?.mode === "mobile_money" && ["a_verifier", "confirme"].includes(c.paiement?.statut)) {
    throw new HttpsError(
      "failed-precondition",
      "Un paiement est déjà déclaré pour cette commande : son montant ne peut plus changer. Faites d'abord refuser la déclaration.",
    );
  }
}

/** Rend au stock disponible tout ce qui était réservé pour la commande. */
async function libererStock(tx: Transaction, commande: FirebaseFirestore.DocumentData) {
  const ecarts = new Map(
    (commande.lignes as LigneCommande[]).map((l) => [l.produitId, -l.quantite]),
  );
  return preparerReservations(tx, commande.entrepotId, ecarts);
}

/** Annule dans la transaction : stock libéré, argent pris sur le wallet rendu. Lectures puis écritures. */
async function executerAnnulation(tx: Transaction, ref: DocumentReference, commande: FirebaseFirestore.DocumentData, uid: string, motif: string) {
  exigerPasValideeAuSiege(commande);
  exigerEtape(commande, STATUTS_ANNULABLES_CENTRE);
  const liberer = await libererStock(tx, commande);
  const pris = prisSurWallet(commande);
  const rendre = pris > 0
    ? await preparerMouvementWallet(tx, String(commande.fboId), pris, 0, {
        type: "remboursement",
        libelle: `Commande annulée, ${commande.titre ?? ""} : montant rendu`.trim(),
        reference: ref.id,
        manque: () => "",
      }, uid)
    : null;
  liberer(uid, ref.id);
  if (rendre) {
    rendre();
    comptesWallet(tx, commande.pays, commande.mode, pris, Number(commande.repartition?.reserveValidation ?? 0), Number(commande.repartition?.fraisValidation ?? 0), -1);
  }
  tx.update(ref, {
    statut: "annulee",
    motifAnnulation: motif,
    ...(pris > 0 ? { rembourse: true } : {}),
    // Plus rien à décider : une demande restée ouverte ne peut plus être acceptée après coup.
    ...(commande.demande?.statut === "en_attente"
      ? { "demande.statut": "refusee", "demande.reponse": "La commande a été annulée.", "demande.decidePar": uid }
      : {}),
    historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("annulee", uid)),
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (payeParClient(commande)) inscrireRemboursement(tx, ref.id, commande, commande.paiement, "Commande annulée");
  if (commande.statut === "assignee") {
    tx.update(db.doc(`deliveries/${ref.id}`), { statut: "annulee", updatedAt: FieldValue.serverTimestamp() });
  }
}

export const annulerCommande = onAppel("annulerCommande", OPTIONS_APPEL, async (req) => {
  const uid = exigerConnexion(req);
  const role = roleDe(req);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const motif = texte(d.motif);
  const ref = db.doc(`orders/${id}`);

  const demande = await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");

    const estProprietaire = role === "fbo" && commande.fboId === uid;
    const estCentreAppel = ["operateur", ...ROLES_ADMIN].includes(role);
    if (!estProprietaire && !estCentreAppel) {
      throw new HttpsError("permission-denied", "Cette commande ne vous appartient pas.");
    }
    if (!estProprietaire) exigerMemePays(req, commande.pays);
    exigerPasValideeAuSiege(commande);

    // Validation payée par le wallet : le distributeur demande, l'administration décide.
    if (estProprietaire && commande.mode === "validation") {
      if (!STATUTS_ANNULABLES_CENTRE.includes(commande.statut)) {
        throw new HttpsError("failed-precondition", "Cette validation ne peut plus être annulée.");
      }
      tx.update(ref, { demande: { type: "annulation", motif, statut: "en_attente", le: Timestamp.now(), par: uid } });
      return true;
    }
    const statuts = estCentreAppel ? STATUTS_ANNULABLES_CENTRE : ["nouvelle", "confirmee"];
    if (!statuts.includes(commande.statut)) {
      throw new HttpsError("failed-precondition", "Cette commande ne peut plus être annulée.");
    }
    await executerAnnulation(tx, ref, commande, uid, motif);
    return false;
  });

  await journaliser(demande ? "annulation_demandee" : "commande_annulee", uid, id, { motif });
  return { id, demande };
});

const TRANSITIONS: Record<string, { vers: string; roles: string[] }> = {
  nouvelle: { vers: "confirmee", roles: ["operateur", ...ROLES_ADMIN] },
  confirmee: { vers: "en_preparation", roles: ["gestionnaire_stock", ...ROLES_ADMIN] },
  en_preparation: { vers: "prete", roles: ["gestionnaire_stock", ...ROLES_ADMIN] },
};


/** Avance la commande d'une étape : confirmation, préparation, prête à livrer. */
export const avancerCommande = onAppel("avancerCommande", OPTIONS_APPEL, async (req) => {
  const uid = exigerConnexion(req);
  const id = texte((req.data as Record<string, unknown> | null)?.id, 200);
  const ref = db.doc(`orders/${id}`);

  const statut = await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    const transition = TRANSITIONS[commande.statut];
    if (!transition) throw new HttpsError("failed-precondition", "Aucune étape suivante possible.");
    if (!transition.roles.includes(roleDe(req))) {
      throw new HttpsError("permission-denied", "Action non autorisée pour ce rôle.");
    }
    // Contrôle qualité obligatoire avant « prête » : bons produits, bonnes quantités, dates, emballage.
    let fraisFixes: Awaited<ReturnType<typeof preparerFrais>> | undefined;
    if (transition.vers === "confirmee" && commande.fraisAFixer) {
      exigerTotalNonVerrouille(commande);
      const saisis = (req.data as Record<string, unknown> | null)?.frais;
      const vide = saisis === undefined || saisis === null || saisis === "";
      let frais: number;
      if (commande.mode === "expedition") {
        if (vide) throw new HttpsError("failed-precondition", "Indiquez les frais d'expédition vers cette ville.");
        frais = lireMontant(saisis);
      } else {
        const tarifs = await tarifsDuPays(tx, commande.pays);
        if (vide && tarifs.fraisMin !== tarifs.fraisMax) {
          throw new HttpsError(
            "failed-precondition",
            `Indiquez les frais de livraison selon le lieu (entre ${tarifs.fraisMin} et ${tarifs.fraisMax} FCFA).`,
          );
        }
        frais = fraisDansFourchette(saisis, tarifs);
      }
      fraisFixes = await preparerFrais(tx, ref, commande, frais, uid);
    }
    fraisFixes?.ecrire();
    tx.update(ref, {
      ...(fraisFixes?.champs ?? {}),
      statut: transition.vers,
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique(transition.vers, uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return transition.vers;
  });

  await journaliser("commande_statut", uid, id, { statut });
  return { id, statut };
});

/**
 * Assigne un livreur à une commande prête (écritures dans la transaction fournie) : mission créée,
 * commission du pays. Utilisé par le centre d'appel et par l'affectation automatique.
 */
export async function affecterLivreur(
  tx: Transaction,
  ref: FirebaseFirestore.DocumentReference,
  commande: FirebaseFirestore.DocumentData,
  livreurId: string,
  uid: string,
) {
  const id = ref.id;
  if (commande.mode === "validation" || commande.mode === "expedition") {
    throw new HttpsError("failed-precondition", "Seule une commande en livraison reçoit un livreur.");
  }
  if (!["prete", "assignee"].includes(commande.statut)) {
    throw new HttpsError("failed-precondition", "La commande n'est pas prête à être livrée.");
  }
  if (commande.fraisAFixer) {
    throw new HttpsError("failed-precondition", "Fixez d'abord les frais de livraison de cette commande.");
  }
  const livreur = (await tx.get(db.doc(`users/${livreurId}`))).data();
  if (!livreur || livreur.role !== "livreur" || livreur.statut !== "actif") {
    throw new HttpsError("failed-precondition", "Ce compte n'est pas un livreur actif.");
  }
  if (livreur.kyc?.statut !== "valide") {
    throw new HttpsError("failed-precondition", "L'identité de ce livreur n'est pas encore vérifiée.");
  }
  if ((livreur.pays || PAYS_DEFAUT) !== (commande.pays || PAYS_DEFAUT)) {
    throw new HttpsError("failed-precondition", "Ce livreur travaille dans un autre pays.");
  }

  const tarifs = await tarifsDuPays(tx, commande.pays);
  const siennes = db.collection("deliveries").where("livreurId", "==", livreurId);
  const gardees = await tx.get(siennes.where("especesRemises", "==", false));
  const aVerifier = await tx.get(siennes.where("mobileAVerifier", "==", true));
  const especes = argentAControler([...gardees.docs, ...aVerifier.docs].map((g) => g.data()));
  if (especes > tarifs.plafondEspeces) {
    throw new HttpsError(
      "failed-precondition",
      `Ce livreur a déjà ${especes} FCFA d'espèces à remettre ou de paiements mobiles à vérifier : réglez-les avant une nouvelle mission.`,
    );
  }
  tx.update(ref, {
    statut: "assignee",
    livreurId,
    historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("assignee", uid)),
    updatedAt: FieldValue.serverTimestamp(),
  });
  tx.set(db.doc(`deliveries/${id}`), {
    commandeId: id,
    livreurId,
    fboId: commande.fboId,
    pays: commande.pays || PAYS_DEFAUT,
    client: commande.client,
    adresse: commande.adresse,
    note: commande.note ?? "",
    lignes: commande.lignes,
    montantAEncaisser: commande.total,
    commission: tarifs.commissionLivreur,
    statut: "assignee",
    montantEncaisse: 0,
    preuvePhoto: null,
    signature: null,
    position: null,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export const assignerLivreur = onAppel("assignerLivreur", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["operateur", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const livreurId = texte(d.livreurId, 128);
  const ref = db.doc(`orders/${id}`);

  await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    await affecterLivreur(tx, ref, commande, livreurId, uid);
  });

  await journaliser("livreur_assigne", uid, id, { livreurId });
  return { id };
});

export const demarrerLivraison = onAppel("demarrerLivraison", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["livreur"]);
  const id = texte((req.data as Record<string, unknown> | null)?.id, 200);

  await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(db.doc(`deliveries/${id}`))).data();
    if (!livraison || livraison.livreurId !== uid) {
      throw new HttpsError("permission-denied", "Cette mission ne vous est pas assignée.");
    }
    if (livraison.statut !== "assignee") {
      throw new HttpsError("failed-precondition", "Cette mission est déjà démarrée.");
    }
    tx.update(db.doc(`deliveries/${id}`), {
      statut: "en_livraison",
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(db.doc(`orders/${id}`), {
      statut: "en_livraison",
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("en_livraison", uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  await journaliser("livraison_demarree", uid, id);
  return { id };
});

export const terminerLivraison = onAppel("terminerLivraison", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["livreur"]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const montant = lireMontant(d.montantEncaisse);
  const preuvePhoto = texte(d.preuvePhoto);
  // La signature du client n'est plus demandée ; seule la photo de remise reste obligatoire.
  const signatureSaisie = texte(d.signature);
  const dossier = `deliveries/${id}/${uid}/`;
  if (!preuvePhoto.startsWith(dossier)) {
    throw new HttpsError("invalid-argument", "Photo de la remise obligatoire.");
  }
  const signature = signatureSaisie.startsWith(dossier) ? signatureSaisie : null;
  const attribuee = (await db.doc(`deliveries/${id}`).get()).data();
  if (attribuee?.livreurId !== uid) throw new HttpsError("permission-denied", "Cette mission ne vous est pas assignée.");
  if (attribuee.statut === "en_livraison") await exigerPhoto(preuvePhoto, "La photo de la remise n'a pas été reçue : reprenez-la.");
  const refCommande = db.doc(`orders/${id}`);
  const refLivraison = db.doc(`deliveries/${id}`);

  await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(refLivraison)).data();
    if (!livraison || livraison.livreurId !== uid) {
      throw new HttpsError("permission-denied", "Cette mission ne vous est pas assignée.");
    }
    if (livraison.statut !== "en_livraison") {
      throw new HttpsError("failed-precondition", "Cette mission n'est pas en cours.");
    }
    const commande = (await tx.get(refCommande)).data()!;
    // Payé par mobile money (confirmé, ou déclaré par le livreur lui-même et en vérification) : rien à
    // encaisser en main propre. Confirmé : l'argent est réparti tout de suite ; en vérification : à la
    // confirmation de l'administration. Un paiement déclaré par le distributeur ne suffit pas tant qu'il
    // n'est pas confirmé : le livreur remettrait la marchandise puis devrait l'argent à sa place.
    const statutPaiement = commande.paiement?.statut;
    const payeMobile = statutPaiement === "confirme" || (statutPaiement === "a_verifier" && commande.paiement?.declarePar === "livreur");
    if (!payeMobile && montant !== livraison.montantAEncaisser) {
      if (statutPaiement === "a_verifier") {
        throw new HttpsError(
          "failed-precondition",
          `Le paiement déclaré par le distributeur n'est pas encore vérifié : attendez la confirmation du centre, ou encaissez ${livraison.montantAEncaisser} FCFA en espèces.`,
        );
      }
      throw new HttpsError("invalid-argument", `Montant attendu : ${livraison.montantAEncaisser} FCFA.`);
    }
    const repartir = commande.paiement?.statut === "confirme" ? await preparerRepartition(tx, refCommande, uid) : null;
    const stocks = await tx.getAll(
      ...(commande.lignes as LigneCommande[]).map((l) =>
        db.doc(`stock/${commande.entrepotId}_${l.produitId}`),
      ),
    );

    // Le produit quitte l'entrepôt : il sort du réservé sans revenir au disponible.
    (commande.lignes as LigneCommande[]).forEach((l, i) => {
      tx.update(stocks[i].ref, { reserve: FieldValue.increment(-l.quantite) });
      tx.create(db.collection("stockMovements").doc(), {
        type: "sortie",
        entrepotId: commande.entrepotId,
        produitId: l.produitId,
        quantite: l.quantite,
        commandeId: id,
        auteurId: uid,
        date: FieldValue.serverTimestamp(),
      });
    });
    tx.update(refLivraison, {
      statut: "livree",
      montantEncaisse: payeMobile ? 0 : montant,
      encaissement: payeMobile ? "mobile_money" : "especes",
      // Espèces : réparties quand l'administration confirme les avoir reçues du livreur.
      especesRemises: payeMobile ? null : false,
      // Déclaré par le livreur, pas encore vérifié : compte dans son plafond jusqu'à la décision.
      mobileAVerifier: payeMobile && statutPaiement === "a_verifier",
      preuvePhoto,
      signature,
      livreeAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(refCommande, {
      statut: "livree",
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("livree", uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    repartir?.();
  });

  await journaliser("livraison_terminee", uid, id, { montant });
  return { id };
});

export const signalerRetour = onAppel("signalerRetour", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["livreur"]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const motif = texte(d.motif);
  if (!motif) throw new HttpsError("invalid-argument", "Indiquez le motif du retour.");
  const refCommande = db.doc(`orders/${id}`);
  const refLivraison = db.doc(`deliveries/${id}`);

  await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(refLivraison)).data();
    if (!livraison || livraison.livreurId !== uid) {
      throw new HttpsError("permission-denied", "Cette mission ne vous est pas assignée.");
    }
    if (livraison.statut !== "en_livraison") {
      throw new HttpsError("failed-precondition", "Cette mission n'est pas en cours.");
    }
    const commande = (await tx.get(refCommande)).data()!;
    // Rien n'a été vendu : le complément pris sur le wallet du distributeur lui revient.
    const pris = commande.rembourse ? 0 : prisSurWallet(commande);
    const rendre = await preparerMouvementWallet(tx, String(commande.fboId), pris, 0, {
      type: "remboursement",
      libelle: `Commande retournée, ${commande.titre ?? ""} : montant rendu`.trim(),
      reference: id,
      manque: () => "",
    }, uid);
    rendre();
    comptesWallet(tx, commande.pays, commande.mode, pris, 0, 0, -1);
    tx.update(refLivraison, {
      statut: "retournee",
      motifRetour: motif,
      // Les produits sont encore chez le livreur : ils restent réservés jusqu'à ce que l'entrepôt les reçoive.
      retourRecu: false,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(refCommande, {
      statut: "retournee",
      motifRetour: motif,
      ...(pris > 0 ? { rembourse: true } : {}),
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("retournee", uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (payeParClient(commande)) inscrireRemboursement(tx, id, commande, commande.paiement, `Commande retournée : ${motif}`);
  });

  await journaliser("livraison_retournee", uid, id, { motif });
  return { id };
});

/**
 * L'entrepôt a reçu les produits d'une commande retournée : ils redeviennent disponibles. Abîmés ou jamais
 * rendus (`perdus`, avec un motif), ils sortent du stock. Le livreur ne peut pas le confirmer lui-même.
 */
export const confirmerRetour = onAppel("confirmerRetour", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["gestionnaire_stock", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const perdus = d.perdus === true;
  const motif = texte(d.motif);
  if (perdus && !motif) throw new HttpsError("invalid-argument", "Indiquez pourquoi les produits ne reviennent pas en stock.");
  const refLivraison = db.doc(`deliveries/${id}`);

  const livreurId = await db.runTransaction(async (tx) => {
    const livraison = (await tx.get(refLivraison)).data();
    const commande = (await tx.get(db.doc(`orders/${id}`))).data();
    if (!livraison || !commande) throw new HttpsError("not-found", "Livraison introuvable.");
    exigerMemePays(req, commande.pays);
    exigerPasSoiMeme(uid, livraison.livreurId);
    if (livraison.statut !== "retournee" || livraison.retourRecu !== false) {
      throw new HttpsError("failed-precondition", "Aucun produit à recevoir pour cette livraison.");
    }
    if (perdus) await sortirStock(tx, commande, id, uid, motif);
    else (await libererStock(tx, commande))(uid, id);
    tx.update(refLivraison, {
      retourRecu: true,
      retourPerdu: perdus,
      ...(motif ? { retourMotif: motif } : {}),
      retourRecuPar: uid,
      retourRecuLe: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return String(livraison.livreurId);
  });

  await journaliser(perdus ? "retour_perdu" : "retour_recu", uid, id, { livreurId, ...(motif ? { motif } : {}) });
  return { id };
});

/**
 * Clôture d'une commande sans livraison : l'achat est validé sur l'ID Forever du bénéficiaire
 * et le produit quitte l'entrepôt.
 */
/** Le stock réservé quitte définitivement l'entrepôt. Lectures d'abord, écritures ensuite. */
async function sortirStock(tx: Transaction, commande: FirebaseFirestore.DocumentData, id: string, uid: string, motif = "") {
  const lignes = commande.lignes as LigneCommande[];
  const stocks = await tx.getAll(...lignes.map((l) => db.doc(`stock/${commande.entrepotId}_${l.produitId}`)));
  lignes.forEach((l, i) => {
    tx.update(stocks[i].ref, { reserve: FieldValue.increment(-l.quantite) });
    tx.create(db.collection("stockMovements").doc(), {
      type: "sortie",
      entrepotId: commande.entrepotId,
      produitId: l.produitId,
      quantite: l.quantite,
      commandeId: id,
      ...(motif ? { motif } : {}),
      auteurId: uid,
      date: FieldValue.serverTimestamp(),
    });
  });
}

/** Le centre d'appel ajuste les frais d'une expédition (colis lourd, autre tarif de la compagnie). */
export const fixerFraisExpedition = onAppel("fixerFraisExpedition", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["operateur", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const frais = lireMontant(d.frais);
  const ref = db.doc(`orders/${id}`);

  await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    if (commande.mode !== "expedition" && commande.mode !== "livraison") {
      throw new HttpsError("failed-precondition", "Cette commande n'a pas de frais de transport.");
    }
    if (!["nouvelle", "confirmee"].includes(commande.statut)) {
      throw new HttpsError("failed-precondition", "Les frais ne peuvent plus changer à cette étape.");
    }
    exigerTotalNonVerrouille(commande);
    if (commande.mode === "livraison") fraisDansFourchette(frais, await tarifsDuPays(tx, commande.pays));
    const { champs, ecrire } = await preparerFrais(tx, ref, commande, frais, uid);
    ecrire();
    tx.update(ref, { ...champs, updatedAt: FieldValue.serverTimestamp() });
  });

  await journaliser("frais_expedition", uid, id, { frais });
  return { id };
});

/**
 * Le colis est remis à la compagnie : le stock sort et le numéro du colis est noté.
 * Si le distributeur n'a pas indiqué de compagnie, celui qui expédie la choisit ici.
 */
export const expedierCommande = onAppel("expedierCommande", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["operateur", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const id = texte(d.id, 200);
  const numeroColis = texte(d.numeroColis, 60);
  const ref = db.doc(`orders/${id}`);

  await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    if (commande.mode !== "expedition") {
      throw new HttpsError("failed-precondition", "Cette commande n'est pas une expédition.");
    }
    if (commande.statut !== "prete") {
      throw new HttpsError("failed-precondition", "La commande doit d'abord être prête.");
    }
    const compagnie = texte(d.compagnie, 80) || String(commande.expedition?.compagnie ?? "");
    if (!compagnie) throw new HttpsError("invalid-argument", "Indiquez la compagnie qui transporte le colis.");
    // Aucun livreur n'encaisse à l'arrivée : l'argent doit être reçu et vérifié avant le départ du colis.
    if (Number(commande.total) > 0 && !payeParClient(commande)) {
      throw new HttpsError(
        "failed-precondition",
        commande.paiement?.statut === "a_verifier"
          ? "Le paiement déclaré n'est pas encore vérifié : confirmez-le avant d'expédier."
          : `Expédition pas encore payée : le distributeur doit déclarer le paiement de ${commande.total} FCFA avant l'envoi.`,
      );
    }

    // Lectures de la répartition d'abord, puis toutes les écritures.
    const repartir = await preparerRepartition(tx, ref, uid);
    await sortirStock(tx, commande, id, uid);
    tx.update(ref, {
      statut: "expediee",
      "expedition.compagnie": compagnie,
      "expedition.numeroColis": numeroColis,
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("expediee", uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
    repartir?.();
  });

  await journaliser("commande_expediee", uid, id, { numeroColis });
  return { id };
});

export const validerSurId = onAppel("validerSurId", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["operateur", ...ROLES_ADMIN]);
  const id = texte((req.data as Record<string, unknown> | null)?.id, 200);
  const ref = db.doc(`orders/${id}`);

  await db.runTransaction(async (tx) => {
    const commande = (await tx.get(ref)).data();
    if (!commande) throw new HttpsError("not-found", "Commande introuvable.");
    exigerMemePays(req, commande.pays);
    if (commande.mode !== "validation") {
      throw new HttpsError("failed-precondition", "Cette commande est à livrer, pas à valider.");
    }
    if (commande.statut !== "prete") {
      throw new HttpsError("failed-precondition", "La commande doit d'abord être prête.");
    }
    exigerSansDemande(commande);

    await sortirStock(tx, commande, id, uid);
    tx.update(ref, {
      statut: "validee",
      historiqueStatuts: FieldValue.arrayUnion(etapeHistorique("validee", uid)),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  await journaliser("commande_validee", uid, id);
  return { id };
});

/** Entrée de marchandise ou correction après inventaire. */
export const ajusterStock = onAppel("ajusterStock", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["gestionnaire_stock", ...ROLES_ADMIN]);
  const d = (req.data ?? {}) as Record<string, unknown>;
  const entrepotId = texte(d.entrepotId, 80) || ENTREPOT_DEFAUT;
  const produitId = texte(d.produitId, 80);
  const type = d.type;
  const quantite = d.quantite;
  if (type !== "entree" && type !== "inventaire") {
    throw new HttpsError("invalid-argument", "Type de mouvement inconnu.");
  }
  if (!Number.isInteger(quantite) || (quantite as number) < 0 || (type === "entree" && quantite === 0)) {
    throw new HttpsError("invalid-argument", "Quantité invalide.");
  }
  const ref = db.doc(`stock/${entrepotId}_${produitId}`);

  await db.runTransaction(async (tx) => {
    if (!(await tx.get(db.doc(`products/${produitId}`))).exists) {
      throw new HttpsError("not-found", "Produit introuvable.");
    }
    const entrepot = (await tx.get(db.doc(`warehouses/${entrepotId}`))).data();
    if (!entrepot) throw new HttpsError("not-found", "Entrepôt introuvable.");
    exigerMemePays(req, entrepot.pays);
    const actuel = (await tx.get(ref)).data();
    const disponible =
      type === "entree" ? Number(actuel?.disponible ?? 0) + (quantite as number) : (quantite as number);
    tx.set(
      ref,
      {
        entrepotId,
        pays: entrepot.pays || PAYS_DEFAUT,
        produitId,
        disponible,
        reserve: actuel?.reserve ?? 0,
        seuilAlerte: actuel?.seuilAlerte ?? 10,
      },
      { merge: true },
    );
    tx.create(db.collection("stockMovements").doc(), {
      type,
      entrepotId,
      produitId,
      quantite,
      motif: texte(d.motif),
      auteurId: uid,
      date: FieldValue.serverTimestamp(),
    });
  });

  await journaliser("stock_ajuste", uid, ref.id, { type, quantite });
  return { id: ref.id };
});

/**
 * Recopie l'historique local des ventes. Ces ventes sont déjà conclues : elles ne touchent
 * pas au stock, et leurs montants d'époque sont conservés tels quels. Le relancer ne crée pas de doublon.
 */
const IMPORT_QUANTITE_MAX = 1000;
const IMPORT_PRIX_MAX = 5_000_000;
const IMPORT_CC_MAX = 10;

export const importerVentes = onAppel("importerVentes", OPTIONS_APPEL, async (req) => {
  const uid = exigerRole(req, ["fbo"]);
  const ventes = (req.data as Record<string, unknown> | null)?.ventes;
  if (!Array.isArray(ventes) || ventes.length > 2000) {
    throw new HttpsError("invalid-argument", "Historique invalide.");
  }

  let importees = 0;
  const lot = db.bulkWriter();
  for (const v of ventes as Record<string, unknown>[]) {
    const idLocal = texte(v.id, 40);
    if (!/^\d+$/.test(idLocal) || !Array.isArray(v.lignes) || v.lignes.length === 0 || v.lignes.length > 100) continue;
    // L'historique vient du téléphone : des valeurs hors limites gonfleraient les CC et le bénéfice
    // (équipe, statistiques). Une vente invalide est ignorée, pas corrigée.
    const lignes = (v.lignes as Record<string, unknown>[]).map((l) => ({
      produitId: texte(l.produitRef, 80),
      ref: texte(l.produitRef, 80),
      nom: texte(l.produitNom, 120),
      quantite: Number(l.quantite),
      prixUnitaire: Number(l.prixUnitaire),
      cc: Number(l.ccUnitaire) || 0,
    }));
    const ligneValide = (l: (typeof lignes)[number]) =>
      Number.isInteger(l.quantite) && l.quantite >= 1 && l.quantite <= IMPORT_QUANTITE_MAX &&
      Number.isFinite(l.prixUnitaire) && l.prixUnitaire >= 0 && l.prixUnitaire <= IMPORT_PRIX_MAX &&
      Number.isFinite(l.cc) && l.cc >= 0 && l.cc <= IMPORT_CC_MAX;
    if (!lignes.every(ligneValide)) continue;
    const sousTotal = lignes.reduce((s, l) => s + l.prixUnitaire * l.quantite, 0);
    const remiseGrade = Number(v.reductionPourcentage) || 0;
    if (remiseGrade < 0 || remiseGrade > Math.max(...Object.values(REMISES))) continue;
    const millis = Number(v.dateMillis) || Date.now();
    if (millis > Date.now()) continue;
    const date = Timestamp.fromMillis(millis);

    lot.create(db.doc(`orders/import_${uid}_${idLocal}`), {
      fboId: uid,
      titre: texte(v.titre, 120) || "Commande",
      client: { id: null, nom: "", telephone: "" },
      adresse: "",
      lignes,
      sousTotal,
      reduction: 0,
      fraisLivraison: 0,
      total: sousTotal,
      ccTotal: Math.round(lignes.reduce((s, l) => s + l.cc * l.quantite, 0) * 1000) / 1000,
      remiseGrade,
      beneficeFbo: Math.floor((sousTotal * remiseGrade) / 100),
      statut: "livree",
      source: "import_local",
      historiqueStatuts: [{ statut: "livree", auteurId: uid, date }],
      livreurId: null,
      createdAt: date,
      updatedAt: date,
    }).then(
      () => {
        importees++;
      },
      () => undefined, // Déjà importée lors d'un précédent passage.
    );
  }
  await lot.close();

  if (importees > 0) await journaliser("ventes_importees", uid, uid, { importees });
  return { importees };
});

export { ROLES_PERSONNEL };
