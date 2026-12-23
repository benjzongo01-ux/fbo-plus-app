import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp as initClient } from "firebase/app";
import { connectAuthEmulator, getAuth as getClientAuth, GoogleAuthProvider, signInWithCredential } from "firebase/auth";
import { getAuth } from "firebase-admin/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lireTexteRecu } from "../functions/src/siege.js";
import { adminDb, cle, codeErreur, compte, fermerApplis, photo, preparerAdmin, PROJET, telephone } from "./outils.js";

/* Quatrième contrôle de sécurité : chaque attaque passait avant sa correction. */
const BF = "Burkina Faso";
const SN = "Sénégal";
const REFUS = "functions/failed-precondition";
type Compte = Awaited<ReturnType<typeof compte>>;
const produit = randomUUID();
const entrepots: Record<string, string> = { [BF]: `c4bf${produit.slice(0, 6)}`, [SN]: `c4sn${produit.slice(0, 6)}` };
let operateur: Compte, stockiste: Compte, admin: Compte;

const lire = async (chemin: string) => (await adminDb().doc(chemin).get()).data();
const stock = async () => (await lire(`stock/${entrepots[BF]}_${produit}`))!;
async function attendre<T>(f: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 60; i++) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Délai dépassé");
}
let n = 0;
const fbo = () => compte("fbo", { grade: "Manager (M)", idDistributeur: `2269${Date.now() % 1e6}${++n}`, prenom: "Awa", nom: "Test" });
const creer = async (u: Compte, pays = BF, quantite = 1) =>
  (await u.appeler("creerCommande", {
    cleIdempotence: cle(), lignes: [{ produitId: produit, quantite }], pays, pourQui: "moi", mode: "livraison",
    clientNom: "Moussa", clientTelephone: "+22670000000", clientQuartier: "Zogona",
  })).id as string;
/** Commande prête à livrer, ses frais fixés. */
async function prete(u: Compte, quantite = 1) {
  const id = await creer(u, BF, quantite);
  await adminDb().doc(`orders/${id}`).update({ statut: "prete", fraisAFixer: false });
  return id;
}
async function partir(id: string, livreur: Compte) {
  await operateur.appeler("assignerLivreur", { id, livreurId: livreur.uid });
  await livreur.appeler("demarrerLivraison", { id });
}

beforeAll(async () => {
  preparerAdmin();
  await adminDb().doc(`products/${produit}`).set({ nom: "Pulpe", reference: "15", prix: 22000, cc: 0.1, actif: true });
  for (const [pays, id] of Object.entries(entrepots)) {
    await adminDb().doc(`warehouses/${id}`).set({ nom: id, pays, actif: true });
    await adminDb().doc(`stock/${id}_${produit}`).set({ entrepotId: id, produitId: produit, pays, disponible: 1000, reserve: 0 });
  }
  [operateur, stockiste, admin] = await Promise.all([compte("operateur"), compte("gestionnaire_stock"), compte("admin")]);
});
afterAll(fermerApplis);

describe("réserve de validation", () => {
  it("les ventes de deux pays ne se mélangent jamais dans le même lot", async () => {
    const u = await fbo();
    const bf = await creer(u, BF);
    const sn = await creer(u, SN);
    for (const id of [bf, sn]) {
      await adminDb().doc(`orders/${id}`).update({ statut: "livree" });
      await attendre(async () => (await lire(`orders/${id}`))?.versValidation);
    }
    // 22 000 de chaque côté : aucun pays n'atteint seul l'achat minimum.
    expect((await adminDb().collection("lotsValidation").where("fboId", "==", u.uid).get()).size).toBe(0);
    const reserves = (await adminDb().collection("reservesValidation").where("fboId", "==", u.uid).get()).docs.map((d) => d.data());
    expect(reserves.map((r) => [r.pays, r.lignes.map((l: { commandeId: string }) => l.commandeId)]).sort()).toEqual([[BF, [bf]], [SN, [sn]]]);
  });
});

describe("produits retournés", () => {
  it("le stock ne revient en vente que lorsque l'entrepôt a reçu les produits", async () => {
    const id = await prete(await fbo(), 2);
    const livreur = await compte("livreur");
    await partir(id, livreur);
    const avant = await stock();
    await livreur.appeler("signalerRetour", { id, motif: "Client absent" });
    expect(await stock()).toMatchObject({ disponible: avant.disponible, reserve: avant.reserve });
    expect(await lire(`deliveries/${id}`)).toMatchObject({ statut: "retournee", retourRecu: false });
    // Tant qu'il garde les produits, il ne peut ni changer de pays ni être supprimé.
    const sa = await compte("super_admin");
    expect(await codeErreur(sa.appeler("definirPays", { uid: livreur.uid, pays: SN }))).toBe(REFUS);
    expect(await codeErreur(sa.appeler("supprimerCompte", { uid: livreur.uid }))).toBe(REFUS);

    const ailleurs = await compte("gestionnaire_stock", { pays: SN });
    for (const qui of [livreur, ailleurs, operateur]) {
      expect(await codeErreur(qui.appeler("confirmerRetour", { id }))).toBe("functions/permission-denied");
    }
    const r = await Promise.all([1, 2].map(() => codeErreur(stockiste.appeler("confirmerRetour", { id }))));
    expect(r.sort()).toEqual(["aucune erreur", REFUS].sort());
    expect(await stock()).toMatchObject({ disponible: avant.disponible + 2, reserve: avant.reserve - 2 });
    expect(await lire(`deliveries/${id}`)).toMatchObject({ retourRecu: true, retourRecuPar: stockiste.uid });
  });

  it("produits jamais rendus ou abîmés : ils sortent du stock au lieu de revenir en vente", async () => {
    const id = await prete(await fbo(), 2);
    const livreur = await compte("livreur");
    await partir(id, livreur);
    const avant = await stock();
    await livreur.appeler("signalerRetour", { id, motif: "Refusée" });
    expect(await codeErreur(stockiste.appeler("confirmerRetour", { id, perdus: true }))).toBe("functions/invalid-argument");
    await stockiste.appeler("confirmerRetour", { id, perdus: true, motif: "Carton ouvert" });
    expect(await stock()).toMatchObject({ disponible: avant.disponible, reserve: avant.reserve - 2 });
  });
});

describe("argent des livreurs", () => {
  it("de faux paiements mobiles ne contournent pas le plafond d'espèces", async () => {
    const u = await fbo();
    const livreur = await compte("livreur");
    const id = await prete(u, 10); // 220 000 FCFA, plafond par défaut : 200 000
    await partir(id, livreur);
    const { id: declaration } = await livreur.appeler("declarerPaiement", { type: "commande", id, operateur: "Orange Money", reference: `FAUX${randomUUID().slice(0, 8)}` });
    await livreur.appeler("terminerLivraison", { id, montantEncaisse: 0, preuvePhoto: await photo(`deliveries/${id}/${livreur.uid}/p.jpg`) });

    const suivante = await prete(u);
    expect(await codeErreur(operateur.appeler("assignerLivreur", { id: suivante, livreurId: livreur.uid }))).toBe(REFUS);
    const { propositions } = await operateur.appeler("proposerLivreurs", { id: suivante });
    expect(propositions.map((p: { livreurId: string }) => p.livreurId)).not.toContain(livreur.uid);
    const sa = await compte("super_admin");
    expect(await codeErreur(sa.appeler("definirPays", { uid: livreur.uid, pays: SN }))).toBe(REFUS);

    // Paiement vérifié : il peut repartir.
    await admin.appeler("deciderDeclaration", { id: declaration, accepter: true });
    await operateur.appeler("assignerLivreur", { id: suivante, livreurId: livreur.uid });
  });
});

describe("dossier d'identité", () => {
  it("un dossier remplacé après avoir été regardé n'est pas validé à l'aveugle", async () => {
    const livreur = await compte("livreur", { kyc: { statut: "aucun" } });
    const sa = await compte("super_admin");
    const [pieceRecto, pieceVerso, selfie] = await Promise.all(["r", "v", "s"].map((p) => photo(`kyc/${livreur.uid}/${p}.jpg`)));
    const dossier = { numeroPiece: "B1", adresse: "Zogona", contactNom: "Ali", contactTelephone: "+22670000001", pieceRecto, pieceVerso, selfie };
    await livreur.appeler("soumettreKyc", dossier);
    const vu = (await lire(`kyc/${livreur.uid}`))!.soumisLe.toMillis();
    await livreur.appeler("soumettreKyc", { ...dossier, numeroPiece: "FAUX" });
    expect(await codeErreur(sa.appeler("deciderKyc", { uid: livreur.uid, valider: true, soumisLe: vu }))).toBe(REFUS);
    const actuel = (await lire(`kyc/${livreur.uid}`))!.soumisLe.toMillis();
    await sa.appeler("deciderKyc", { uid: livreur.uid, valider: true, soumisLe: actuel });
  });
});

describe("connexion par code email", () => {
  it("un compte Google ou un numéro posés par un tiers avant la preuve de l'adresse ne servent plus", async () => {
    const email = `victime.${randomUUID().slice(0, 8)}@gmail.com`;
    const sub = randomUUID();
    const pirate = await getAuth().createUser({ email, password: "Attaquant#123", emailVerified: false, phoneNumber: telephone() });
    await getAuth().updateUser(pirate.uid, { providerToLink: { providerId: "google.com", uid: sub, email: "pirate@gmail.com" } });
    await adminDb().doc(`fcmTokens/${sub}`).set({ userId: pirate.uid });

    const visiteur = await compte();
    const { demande } = await visiteur.appeler("demanderCodeEmail", { email });
    const mail = (await adminDb().collection("mail").where("to", "==", email).get()).docs[0].data();
    await visiteur.appeler("verifierCodeEmail", { email, demande, code: /(\d{6})/.exec(mail.message.subject)![1] });

    const apres = await getAuth().getUserByEmail(email);
    expect(apres.phoneNumber).toBeUndefined();
    expect(apres.providerData.map((p) => p.providerId)).not.toContain("google.com");
    expect(await lire(`fcmTokens/${sub}`)).toBeUndefined();
    const app = initClient({ apiKey: "demo", projectId: PROJET }, randomUUID());
    const auth = getClientAuth(app);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    const jeton = JSON.stringify({ sub, email: "pirate@gmail.com", email_verified: true });
    const { user } = await signInWithCredential(auth, GoogleAuthProvider.credential(jeton));
    expect(user.uid).not.toBe(apres.uid);
    await deleteApp(app);
  });
});

describe("saisies piégées", () => {
  it("un reçu piégé ne fige pas le serveur", () => {
    const debut = performance.now();
    lireTexteRecu(`12 A${" 111".repeat(1000)} X`);
    expect(performance.now() - debut).toBeLessThan(200);
  });

  it("un pays inventé dans le profil revient au pays par défaut", async () => {
    const u = await compte("fbo", { pays: "constructor" });
    const { id } = await u.appeler("declarerPaiement", { type: "recharge", cleIdempotence: cle(), montant: 5000, operateur: "Orange Money", reference: `R${randomUUID().slice(0, 9)}` });
    expect((await lire(`declarations/${id}`))?.pays).toBe(BF);
  });
});
