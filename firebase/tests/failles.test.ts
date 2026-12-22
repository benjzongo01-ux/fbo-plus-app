import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, cle, codeErreur, compte, fermerApplis, preparerAdmin } from "./outils.js";

/* Attaques trouvées au contrôle du 22 décembre 2026 : chacune passait avant sa correction. Au Sénégal. */
const SN = "Sénégal";
const REFUS = "functions/failed-precondition";
type Compte = Awaited<ReturnType<typeof compte>>;
let produit: string;
let operateur: Compte, stockiste: Compte, admin: Compte, sa: Compte;

const lire = async (chemin: string) => (await adminDb().doc(chemin).get()).data();
const wallet = async (uid: string) => (await lire(`wallets/${uid}`)) ?? {};
const reference = () => `TX${randomUUID().slice(0, 10).toUpperCase()}`;
const remplir = (uid: string, solde: number, plus: object = {}) =>
  adminDb().doc(`wallets/${uid}`).set({ uid, solde, bloque: 0, dette: 0, pays: SN, ...plus });
let n = 0;
async function fbo(depart = 0, plus: Record<string, unknown> = {}) {
  const u = await compte("fbo", { grade: "Manager (M)", idDistributeur: `2217${Date.now() % 1e6}${++n}`, prenom: "Awa", nom: "Diop", pays: SN, ...plus });
  if (depart) await remplir(u.uid, depart);
  return u;
}
const creer = (u: Compte, plus: object = {}) =>
  u.appeler("creerCommande", {
    cleIdempotence: cle(), lignes: [{ produitId: produit, quantite: 2 }], pays: SN, pourQui: "moi", mode: "livraison",
    clientNom: "Moussa", clientTelephone: "+221770000000", clientQuartier: "Plateau", ...plus,
  });
const EXPEDITION = { mode: "expedition", villeExpedition: "Kédougou", destinataireNom: "Issa", destinataireTelephone: "+221770000001" };
const recharger = (u: Compte, operateurMobile: string, montant = 100000) =>
  u.appeler("declarerPaiement", { type: "recharge", cleIdempotence: cle(), montant, operateur: operateurMobile, reference: reference() });
/** Un livreur retire avec son code PIN. */
const retirer = async (l: Compte, montant: number) => {
  if (!(await lire(`userSecrets/${l.uid}`))) await l.appeler("definirPin", { pin: "4827" });
  return (await l.appeler("demanderRetrait", { cleIdempotence: cle(), montant, operateur: "Wave", numero: "770000002", pin: "4827" })).id as string;
};

beforeAll(async () => {
  preparerAdmin();
  produit = randomUUID();
  await adminDb().doc("warehouses/dakar").set({ nom: "Dakar", pays: SN, actif: true });
  await adminDb().doc(`products/${produit}`).set({ nom: "Pulpe", reference: "15", prix: 22000, cc: 0.1, actif: true });
  await adminDb().doc(`stock/dakar_${produit}`).set({ disponible: 1000, reserve: 0 });
  await adminDb().doc(`tarifsPays/${SN}`).set({ fraisLivraison: 1500, fraisMin: 1000, fraisMax: 2000, commissionLivreur: 1000 });
  [operateur, stockiste, admin, sa] = await Promise.all([
    compte("operateur", { pays: SN }), compte("gestionnaire_stock", { pays: SN }), compte("admin", { pays: SN }), compte("super_admin", { pays: SN }),
  ]);
});
afterAll(fermerApplis);

describe("monnaie : les wallets sont en francs CFA", () => {
  it("des francs guinéens ne deviennent pas des francs CFA (recharge, retrait, commande)", async () => {
    const u = await fbo(0, { pays: "Guinée" });
    expect(await codeErreur(recharger(u, "Orange Money"))).toBe("functions/unavailable");
    await adminDb().doc("warehouses/conakry_essai").set({ nom: "Conakry", pays: "Guinée", actif: true });
    await adminDb().doc(`stock/conakry_essai_${produit}`).set({ disponible: 10, reserve: 0 });
    const r = await codeErreur(creer(u, { pays: "Guinée" }));
    await adminDb().doc("warehouses/conakry_essai").delete();
    expect(r).toBe("functions/unavailable");
    const l = await compte("livreur", { pays: "Guinée" });
    await remplir(l.uid, 20000);
    await l.appeler("definirPin", { pin: "4827" });
    expect(await codeErreur(l.appeler("demanderRetrait", { cleIdempotence: cle(), montant: 10000, operateur: "Orange Money", numero: "620000000", pin: "4827" }))).toBe("functions/unavailable");
  });
});

describe("frais de transport à la charge du distributeur", () => {
  const AUX_FRAIS_DU_FBO = { ...EXPEDITION, prixClient: 22880, clientPaieLivraison: false };

  it("des frais plus élevés que prévu sont pris sur le wallet, jamais laissés en dette", async () => {
    const u = await fbo(3000);
    const { id } = await creer(u, AUX_FRAIS_DU_FBO);
    expect((await wallet(u.uid)).solde).toBe(1000);
    // 20 000 F de transport : le wallet ne les couvre pas, la commande n'avance pas.
    expect(await codeErreur(operateur.appeler("avancerCommande", { id, frais: 20000 }))).toBe(REFUS);
    expect(await codeErreur(operateur.appeler("fixerFraisExpedition", { id, frais: 20000 }))).toBe(REFUS);
    expect(await lire(`orders/${id}`)).toMatchObject({ statut: "nouvelle", complementWallet: 2000 });

    await remplir(u.uid, 19000);
    const complements = async () => Number((await lire(`comptesPlateforme/${SN}`))?.complements ?? 0);
    const avant = await complements();
    await operateur.appeler("avancerCommande", { id, frais: 20000 });
    expect(await wallet(u.uid)).toMatchObject({ solde: 1000, dette: 0 });
    expect(await complements()).toBe(avant + 18000);
    // Corrigés à la baisse : la différence revient tout de suite.
    await operateur.appeler("fixerFraisExpedition", { id, frais: 5000 });
    expect(await wallet(u.uid)).toMatchObject({ solde: 16000, dette: 0 });

    await u.appeler("declarerPaiement", { type: "commande", id, operateur: "Wave", reference: reference() });
    await admin.appeler("deciderDeclaration", { id: (await lire(`orders/${id}`))!.paiement.declarationId, accepter: true });
    await stockiste.appeler("avancerCommande", { id });
    await stockiste.appeler("avancerCommande", { id });
    await operateur.appeler("expedierCommande", { id, compagnie: "Bus" });
    expect((await lire(`orders/${id}`))!.repartition).toMatchObject({ benefice: 0, fraisLivraison: 5000 });
    expect(await wallet(u.uid)).toMatchObject({ solde: 16000, dette: 0 });
    expect(await complements()).toBe(avant - 2000); // les 2 000 F pris à la création sont utilisés aussi
  });

  it("annulée après le changement de frais : tout ce qui a été pris est rendu", async () => {
    const u = await fbo(30000);
    const { id } = await creer(u, AUX_FRAIS_DU_FBO);
    await operateur.appeler("avancerCommande", { id, frais: 12000 });
    expect((await wallet(u.uid)).solde).toBe(18000);
    await operateur.appeler("annulerCommande", { id, motif: "Rupture" });
    expect((await wallet(u.uid)).solde).toBe(30000);
  });
});

describe("retraits", () => {
  it("refusé : l'argent rendu règle d'abord la dette", async () => {
    const l = await compte("livreur", { pays: SN });
    await remplir(l.uid, 20000);
    const id = await retirer(l, 20000);
    await adminDb().doc(`wallets/${l.uid}`).update({ dette: 5000 });
    await admin.appeler("deciderRetrait", { id, decision: "refuser", motif: "Numéro faux" });
    expect(await wallet(l.uid)).toMatchObject({ solde: 15000, bloque: 0, dette: 0 });
  });

  it("une somme due ne peut pas être retirée", async () => {
    const l = await compte("livreur", { pays: SN });
    await remplir(l.uid, 20000, { dette: 12000 });
    expect(await codeErreur(retirer(l, 10000))).toBe(REFUS);
  });

  it("compte suspendu : ses retraits en attente sont gelés, puis reprennent s'il est réactivé", async () => {
    const l = await compte("livreur", { pays: SN });
    await remplir(l.uid, 20000);
    const id = await retirer(l, 10000);
    await sa.appeler("definirStatut", { uid: l.uid, statut: "suspendu" });
    expect(await lire(`retraits/${id}`)).toMatchObject({ statut: "en_attente", gele: true });
    expect(await codeErreur(admin.appeler("deciderRetrait", { id, decision: "valider" }))).toBe(REFUS);
    expect(await wallet(l.uid)).toMatchObject({ solde: 10000, bloque: 10000 });
    await sa.appeler("definirStatut", { uid: l.uid, statut: "actif" });
    expect(await lire(`retraits/${id}`)).toMatchObject({ gele: false });
    await admin.appeler("deciderRetrait", { id, decision: "valider" });
  });
});

describe("personne ne décide pour son propre argent", () => {
  it("un membre devenu administrateur ne valide ni ses retraits, ni ses dépôts, ni ses espèces", async () => {
    const moi = await compte("admin", { pays: SN });
    const retrait = adminDb().collection("retraits").doc();
    await retrait.set({ uid: moi.uid, pays: SN, montant: 5000, statut: "en_attente", mouvementId: "m" });
    await remplir(moi.uid, 0, { bloque: 5000 });
    await adminDb().doc(`wallets/${moi.uid}/mouvements/m`).set({ statut: "en_attente" });
    expect(await codeErreur(moi.appeler("deciderRetrait", { id: retrait.id, decision: "valider" }))).toBe("functions/permission-denied");

    const depot = adminDb().collection("declarations").doc();
    await depot.set({ type: "recharge", uid: moi.uid, fboId: moi.uid, pays: SN, montant: 1000000, operateur: "Wave", reference: "FAUX1", statut: "en_attente" });
    expect(await codeErreur(moi.appeler("deciderDeclaration", { id: depot.id, accepter: true }))).toBe("functions/permission-denied");
    expect((await wallet(moi.uid)).solde).toBe(0);

    const id = randomUUID();
    await adminDb().doc(`orders/${id}`).set({ pays: SN, fboId: "x", total: 1000, lignes: [], statut: "livree" });
    await adminDb().doc(`deliveries/${id}`).set({ pays: SN, livreurId: moi.uid, statut: "livree", encaissement: "especes", especesRemises: false, montantEncaisse: 1000 });
    expect(await codeErreur(moi.appeler("confirmerRemiseEspeces", { id }))).toBe("functions/permission-denied");

    const fiche = adminDb().doc(`remboursements/${randomUUID().replace(/-/g, "").padEnd(40, "0")}`);
    await fiche.set({ commandeId: id, fboId: moi.uid, pays: SN, montant: 1000, statut: "a_rembourser" });
    expect(await codeErreur(moi.appeler("confirmerRemboursement", { id: fiche.id, reference: "ENVOI-1" }))).toBe("functions/permission-denied");
  });
});

describe("compte supprimé", () => {
  it("refusé tant qu'il reste de l'argent, une dette, un dépôt, une commande ou des espèces", async () => {
    const essai = async (u: Compte) => codeErreur(sa.appeler("supprimerCompte", { uid: u.uid }));
    for (const etat of [{ solde: 500 }, { solde: 0, bloque: 500 }, { solde: 0, dette: 500 }]) {
      const u = await fbo();
      await remplir(u.uid, etat.solde, etat);
      expect(await essai(u), JSON.stringify(etat)).toBe(REFUS);
    }
    const depot = await fbo();
    await recharger(depot, "Wave", 1000);
    expect(await essai(depot)).toBe(REFUS);

    const vendeur = await fbo();
    const { id } = await creer(vendeur);
    expect(await essai(vendeur)).toBe(REFUS);
    await vendeur.appeler("annulerCommande", { id, motif: "Erreur" });
    expect(await essai(vendeur)).toBe("aucune erreur");

    const livreur = await compte("livreur", { pays: SN });
    const mission = adminDb().doc(`deliveries/${randomUUID()}`);
    await mission.set({ pays: SN, livreurId: livreur.uid, statut: "livree", encaissement: "especes", especesRemises: false });
    expect(await essai(livreur)).toBe(REFUS);
    await mission.update({ especesRemises: true });
    expect(await essai(livreur)).toBe("aucune erreur");
  });
});

it("une ancienne vente importée ne se paie pas : son montant vient du téléphone", async () => {
  const u = await fbo(0);
  await u.appeler("importerVentes", { ventes: [{ id: "1", titre: "Vente", dateMillis: Date.now() - 1000, lignes: [{ produitRef: "15", produitNom: "Pulpe", quantite: 1, prixUnitaire: 500000, ccUnitaire: 0 }] }] });
  await adminDb().doc(`orders/import_${u.uid}_1`).update({ pays: SN });
  expect(await codeErreur(u.appeler("declarerPaiement", { type: "commande", id: `import_${u.uid}_1`, operateur: "Wave", reference: reference() }))).toBe(REFUS);
});
