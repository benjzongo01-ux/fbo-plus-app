import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, cle, codeErreur, compte, fermerApplis, preparerAdmin, photo } from "./outils.js";

/*
 * Argent des commandes qui ne se passent pas comme prévu : annulées, retournées, payées deux fois,
 * expédiées, ou validées au siège avant l'arrivée de l'argent. Au Sénégal, avec ses propres données.
 * Le dernier test vérifie la caisse entière : chaque franc encaissé se retrouve quelque part.
 */
const SN = "Sénégal";
type Compte = Awaited<ReturnType<typeof compte>>;
let produit: string;
let operateur: Compte, stockiste: Compte, admin: Compte;
let caisseAvant = 0;
/** Titulaires créés ici, avec l'argent qu'ils avaient au départ. */
const titulaires = new Map<string, number>();

const lire = async (chemin: string) => (await adminDb().doc(chemin).get()).data();
const solde = async (uid: string) => Number((await lire(`wallets/${uid}`))?.solde ?? 0);
const commande = async (id: string) => (await lire(`orders/${id}`))!;
const stock = async () => (await lire(`stock/dakar_${produit}`))!;
const reference = () => `TX${randomUUID().slice(0, 10).toUpperCase()}`;
const rembourses = async (id: string) => (await adminDb().collection("remboursements").where("commandeId", "==", id).get()).docs;
const REFUS = "functions/failed-precondition";

/** Ce que la plateforme détient, moins ce qu'elle a attribué à ses propres comptes : dû aux wallets. */
async function caisse() {
  const c = (await lire(`comptesPlateforme/${SN}`)) ?? {};
  const v = (k: string) => Number(c[k] ?? 0);
  return v("encaisse") + v("complements") - v("payeSiege") - v("reserveValidation") - v("livraison") - v("commissions");
}

let n = 0;
async function fbo(depart = 0) {
  const u = await compte("fbo", { grade: "Manager (M)", idDistributeur: `2218${Date.now() % 1e6}${++n}`, prenom: "Awa", nom: "Diop", pays: SN });
  if (depart) await adminDb().doc(`wallets/${u.uid}`).set({ uid: u.uid, solde: depart, bloque: 0, dette: 0, pays: SN });
  titulaires.set(u.uid, depart);
  return u;
}
const creer = async (u: Compte, plus: object = {}) =>
  (await u.appeler("creerCommande", {
    cleIdempotence: cle(), lignes: [{ produitId: produit, quantite: 2 }], pays: SN, pourQui: "moi", mode: "livraison",
    clientNom: "Moussa", clientTelephone: "+221770000000", clientQuartier: "Plateau", ...plus,
  })).id as string;
async function preparer(id: string, frais?: number) {
  await operateur.appeler("avancerCommande", { id, frais });
  await stockiste.appeler("avancerCommande", { id });
  await stockiste.appeler("avancerCommande", { id });
}
async function partir(id: string) {
  await preparer(id, 1500);
  const livreur = await compte("livreur", { pays: SN });
  titulaires.set(livreur.uid, 0);
  await operateur.appeler("assignerLivreur", { id, livreurId: livreur.uid });
  await livreur.appeler("demarrerLivraison", { id });
  return livreur;
}
const terminer = async (l: Compte, id: string, montantEncaisse: number) =>
  l.appeler("terminerLivraison", { id, montantEncaisse, preuvePhoto: await photo(`deliveries/${id}/${l.uid}/photo.jpg`) });
const declarer = async (qui: Compte, id: string) =>
  (await qui.appeler("declarerPaiement", { type: "commande", id, operateur: "Wave", reference: reference() })).id as string;
const decider = (id: string, accepter: boolean) => admin.appeler("deciderDeclaration", { id, accepter, ...(accepter ? {} : { motif: "Introuvable" }) });
async function lotDe(uid: string) {
  for (let i = 0; i < 60; i++) {
    const lot = (await adminDb().collection("lotsValidation").where("fboId", "==", uid).get()).docs[0];
    if (lot) return lot;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Lot introuvable");
}

beforeAll(async () => {
  preparerAdmin();
  produit = randomUUID();
  await adminDb().doc("warehouses/dakar").set({ nom: "Dakar", pays: SN, actif: true });
  await adminDb().doc(`products/${produit}`).set({ nom: "Pulpe", reference: "15", prix: 22000, cc: 0.1, actif: true });
  await adminDb().doc(`stock/dakar_${produit}`).set({ disponible: 1000, reserve: 0 });
  await adminDb().doc(`tarifsPays/${SN}`).set({ fraisLivraison: 1500, fraisMin: 1000, fraisMax: 2000, commissionLivreur: 1000 });
  [operateur, stockiste, admin] = await Promise.all([
    compte("operateur", { pays: SN }), compte("gestionnaire_stock", { pays: SN }), compte("admin", { pays: SN }),
  ]);
  caisseAvant = await caisse();
});
afterAll(fermerApplis);

describe("demandes du distributeur sur une validation", () => {
  it("après une annulation, une ancienne demande ne rend plus d'argent ni de stock", async () => {
    const u = await fbo(200000);
    const avant = await stock();
    const id = await creer(u, { mode: "validation", lignes: [{ produitId: produit, quantite: 5 }] });
    await u.appeler("modifierCommande", { id, lignes: [{ produitId: produit, quantite: 1 }] });
    await operateur.appeler("annulerCommande", { id, motif: "Rupture" });
    expect((await commande(id)).demande).toMatchObject({ statut: "refusee" });
    expect(await codeErreur(operateur.appeler("deciderDemande", { id, accepter: true }))).toBe(REFUS);
    // Demande restée ouverte sur une ancienne commande : même refus, l'état est revérifié.
    for (const type of ["modification", "annulation"]) {
      await adminDb().doc(`orders/${id}`).update({ demande: { type, statut: "en_attente", lignes: [{ produitId: produit, quantite: 1 }] } });
      expect(await codeErreur(operateur.appeler("deciderDemande", { id, accepter: true }))).toBe(REFUS);
    }
    expect(await solde(u.uid)).toBe(200000);
    expect(await stock()).toMatchObject({ disponible: avant.disponible, reserve: avant.reserve });
  });

  it("une validation ne part pas au siège tant qu'une demande attend ; validée, elle ne se rembourse plus", async () => {
    const u = await fbo(100000);
    const id = await creer(u, { mode: "validation" });
    await preparer(id);
    await u.appeler("annulerCommande", { id, motif: "Erreur" });
    expect(await codeErreur(operateur.appeler("validerSurId", { id }))).toBe(REFUS);
    await operateur.appeler("deciderDemande", { id, accepter: false, motif: "Trop tard" });
    await operateur.appeler("validerSurId", { id });
    const paye = await solde(u.uid);
    await adminDb().doc(`orders/${id}`).update({ demande: { type: "annulation", statut: "en_attente" } });
    expect(await codeErreur(operateur.appeler("deciderDemande", { id, accepter: true }))).toBe(REFUS);
    expect(await solde(u.uid)).toBe(paye);
  });

  it("deux acceptations en même temps : un seul remboursement", async () => {
    const u = await fbo(100000);
    const id = await creer(u, { mode: "validation" });
    await u.appeler("annulerCommande", { id, motif: "Erreur" });
    const r = await Promise.all([1, 2, 3].map(() => codeErreur(operateur.appeler("deciderDemande", { id, accepter: true }))));
    expect(r.filter((c) => c === REFUS)).toHaveLength(2);
    expect(await solde(u.uid)).toBe(100000);
  });
});

describe("commande annulée ou retournée", () => {
  it("retour : le complément pris sur le wallet revient en entier, une seule fois", async () => {
    const u = await fbo(3000);
    const id = await creer(u, { prixClient: 22880, clientPaieLivraison: false });
    expect(await solde(u.uid)).toBe(1000);
    const livreur = await partir(id);
    await livreur.appeler("signalerRetour", { id, motif: "Client absent" });
    expect(await solde(u.uid)).toBe(3000);
    expect(await commande(id)).toMatchObject({ statut: "retournee", rembourse: true });
    expect(await codeErreur(livreur.appeler("signalerRetour", { id, motif: "Encore" }))).toBe(REFUS);
    expect(await solde(u.uid)).toBe(3000);
  });

  it("client déjà payé puis annulation : à rembourser, puis remboursé une seule fois par l'administration du pays", async () => {
    const u = await fbo();
    const id = await creer(u);
    await operateur.appeler("avancerCommande", { id, frais: 1500 });
    await decider(await declarer(u, id), true);
    await operateur.appeler("annulerCommande", { id, motif: "Rupture" });
    const [fiche, ...autres] = await rembourses(id);
    expect(autres).toHaveLength(0);
    expect(fiche.data()).toMatchObject({ montant: 45500, operateur: "Wave", statut: "a_rembourser", pays: SN, clientTelephone: "+221770000000" });
    expect(await solde(u.uid)).toBe(0);

    const demande = { id: fiche.id, reference: "ENVOI-778" };
    for (const qui of [u, operateur, await compte("admin", { pays: "Burkina Faso" })]) {
      expect(await codeErreur(qui.appeler("confirmerRemboursement", demande))).toBe("functions/permission-denied");
    }
    expect(await codeErreur(admin.appeler("confirmerRemboursement", { id: fiche.id }))).toBe("functions/invalid-argument");
    await admin.appeler("confirmerRemboursement", demande);
    expect(await codeErreur(admin.appeler("confirmerRemboursement", demande))).toBe(REFUS);
    expect((await fiche.ref.get()).data()).toMatchObject({ statut: "rembourse", referenceEnvoi: "ENVOI-778", remboursePar: admin.uid });
    expect((await commande(id)).remboursement).toMatchObject({ statut: "rembourse", montant: 45500 });
  });

  it("paiement confirmé après l'annulation, ou avant un retour : à rembourser aussi", async () => {
    const u = await fbo();
    const annulee = await creer(u);
    await operateur.appeler("avancerCommande", { id: annulee, frais: 1500 });
    const d = await declarer(u, annulee);
    await u.appeler("annulerCommande", { id: annulee, motif: "Erreur" });
    expect(await rembourses(annulee)).toHaveLength(0); // argent pas encore vérifié
    await decider(d, true);
    expect((await rembourses(annulee)).map((r) => r.data().montant)).toEqual([45500]);

    const retour = await creer(u);
    const livreur = await partir(retour);
    await decider(await declarer(livreur, retour), true);
    await livreur.appeler("signalerRetour", { id: retour, motif: "Refusée" });
    expect((await rembourses(retour)).map((r) => r.data().montant)).toEqual([45500]);
    expect(await solde(u.uid)).toBe(0);
  });
});

describe("expédition", () => {
  const VERS_THIES = { mode: "expedition", villeExpedition: "Thiès", destinataireNom: "Issa", destinataireTelephone: "+221770000001" };

  it("le colis ne part qu'une fois payé, et l'argent est réparti une seule fois", async () => {
    const u = await fbo();
    const id = await creer(u, VERS_THIES);
    await preparer(id, 3000);
    const envoyer = () => operateur.appeler("expedierCommande", { id, compagnie: "Bus" });
    const reserve = (await stock()).reserve;
    expect(await codeErreur(envoyer())).toBe(REFUS);
    const refusee = await declarer(u, id);
    expect(await codeErreur(envoyer())).toBe(REFUS); // déclaré ne veut pas dire reçu
    await decider(refusee, false);
    expect(await codeErreur(envoyer())).toBe(REFUS);
    expect((await stock()).reserve).toBe(reserve);
    await decider(await declarer(u, id), true);
    const r = await Promise.all([codeErreur(envoyer()), codeErreur(envoyer())]);
    expect(r.filter((c) => c === REFUS)).toHaveLength(1);
    expect(await commande(id)).toMatchObject({
      statut: "expediee",
      repartition: { encaisse: 47000, reserveValidation: 22880, fraisLivraison: 3000, commissionLivreur: 0, benefice: 21120 },
    });
    expect(await solde(u.uid)).toBe(21120);
  });

  it("ancien colis parti sans paiement : réparti quand l'argent arrive", async () => {
    const u = await fbo();
    const id = await creer(u, VERS_THIES);
    await preparer(id, 3000);
    await adminDb().doc(`orders/${id}`).update({ statut: "expediee" });
    await decider(await declarer(u, id), true);
    expect(await solde(u.uid)).toBe(21120);
  });
});

describe("paiements déclarés", () => {
  it("un point, un tiret ou des minuscules en plus : toujours la même référence", async () => {
    const u = await fbo();
    const base = reference();
    const recharger = (ref: string) =>
      codeErreur(u.appeler("declarerPaiement", { type: "recharge", cleIdempotence: cle(), montant: 5000, operateur: "Wave", reference: ref }));
    await u.appeler("declarerPaiement", { type: "recharge", cleIdempotence: cle(), montant: 5000, operateur: "Wave", reference: base });
    for (const ref of [base, `${base}.`, `${base.slice(0, 4)}-${base.slice(4)}`, `_${base}/`, base.toLowerCase()]) {
      expect(await recharger(ref)).toBe("functions/already-exists");
    }
    expect(await recharger("A.-_/")).toBe("functions/invalid-argument");
  });

  it("refuser une déclaration ne touche pas un paiement confirmé autrement ; l'accepter la rend au client", async () => {
    for (const accepter of [false, true]) {
      const u = await fbo();
      const id = await creer(u);
      const livreur = await partir(id);
      await livreur.appeler("demanderPaiementLivraison", { id, operateur: "Wave", numero: "771234567" });
      const d = await declarer(u, id);
      await livreur.appeler("confirmerPaiementSimule", { id, succes: true });
      await decider(d, accepter);
      expect((await commande(id)).paiement).toMatchObject({ statut: "confirme", montant: 45500 });
      expect(await rembourses(id)).toHaveLength(accepter ? 1 : 0);
      await terminer(livreur, id, 0);
      expect(await solde(u.uid)).toBe(21120);
    }
  });

  it("déclaration corrigée après un refus : l'argent est réparti et le livreur ne doit plus rien", async () => {
    const u = await fbo();
    const id = await creer(u);
    const livreur = await partir(id);
    const fausse = await declarer(livreur, id);
    await terminer(livreur, id, 0);
    await decider(fausse, false);
    expect(await lire(`deliveries/${id}`)).toMatchObject({ encaissement: "especes", especesRemises: false });
    await decider(await declarer(livreur, id), true);
    expect(await lire(`deliveries/${id}`)).toMatchObject({ encaissement: "mobile_money", montantEncaisse: 0, especesRemises: null });
    expect(await rembourses(id)).toHaveLength(0);
    expect(await solde(u.uid)).toBe(21120);
    expect(await codeErreur(operateur.appeler("confirmerRemiseEspeces", { id }))).toBe(REFUS);
  });
});

describe("validation au siège avant l'arrivée des espèces", () => {
  it("la facture réelle est retenue à la remise des espèces", async () => {
    const u = await fbo();
    const id = await creer(u);
    const livreur = await partir(id);
    await terminer(livreur, id, 45500);
    const lot = await lotDe(u.uid);
    expect(await codeErreur(operateur.appeler("validerLotSiege", { id: lot.id, reference: "F" }))).toBe("functions/invalid-argument");
    const r = await operateur.appeler("validerLotSiege", { id: lot.id, reference: "F1", montantFacture: 20000, prixFactures: { [produit]: 10000 } });
    expect(r.regularisation).toMatchObject({ ecart: 0, reserveRetenue: 0 });
    expect(await solde(u.uid)).toBe(0);
    await operateur.appeler("confirmerRemiseEspeces", { id });
    // 45 500 − 20 000 de facture réelle − 1 500 de livraison : rien n'est gardé en trop.
    expect(await commande(id)).toMatchObject({ repartition: { reserveValidation: 20000, benefice: 24000 }, regularisation: { lotId: lot.id } });
    expect(await solde(u.uid)).toBe(24000);
  });
});

describe("caisse", () => {
  it("après tous ces cas, chaque franc encaissé se retrouve dans un wallet ou un compte", async () => {
    let gagne = 0;
    for (const [uid, depart] of titulaires) {
      const w = (await lire(`wallets/${uid}`)) ?? {};
      gagne += Number(w.solde ?? 0) + Number(w.bloque ?? 0) - Number(w.dette ?? 0) - depart;
    }
    // Les validations sont payées par le wallet : leur part « encaissée » vient des titulaires eux-mêmes.
    const validations = (await adminDb().collection("orders").where("mode", "==", "validation").get()).docs
      .filter((d) => titulaires.has(d.data().fboId) && d.data().statut !== "annulee")
      .reduce((s, d) => s + Number(d.data().paiement.montant), 0);
    // Les compléments reviennent à l'encaissement à la répartition, ou au wallet au retour : solde nul ici.
    expect((await caisse()) - caisseAvant).toBe(gagne + validations);
    expect((await stock()).reserve).toBeGreaterThanOrEqual(0);
  });
});
