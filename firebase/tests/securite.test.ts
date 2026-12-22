import { createHash, randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInAnonymously } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getAuth as getAuthAdmin } from "firebase-admin/auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminDb, cle, codeErreur, compte, fermerApplis, preparerAdmin, PROJET } from "./outils.js";

/* Contrôle de sécurité du 22 décembre 2026, hors argent des distributeurs : livreurs, codes email, boutique. */
const applis: ReturnType<typeof initializeApp>[] = [];
beforeAll(preparerAdmin);
afterAll(async () => {
  await Promise.all(applis.map((a) => deleteApp(a)));
  await fermerApplis();
});

const empreinte = (t: string) => createHash("sha256").update(t).digest("hex");
const compteur = (prefixe: string, valeur: string) => adminDb().doc(`limitesDebit/${prefixe}_${empreinte(valeur).slice(0, 32)}`);
const plein = (action: string, nombre: number) => ({ [action]: { debut: Date.now(), nombre } });

/** Téléphone pas encore connecté, ou visiteur anonyme de la boutique. */
async function appareil(anonyme = false) {
  const app = initializeApp({ apiKey: "demo", projectId: PROJET }, `securite-${randomUUID()}`);
  applis.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  if (anonyme) await signInAnonymously(auth);
  const functions = getFunctions(app, "europe-west1");
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  return async (nom: string, data: unknown = {}) => (await httpsCallable(functions, nom)(data)).data as Record<string, any>;
}

describe("retraits des livreurs", () => {
  const retrait = (plus: object = {}) => ({ cleIdempotence: cle(), montant: 5000, operateur: "Orange Money", numero: "70123456", ...plus });

  it("un livreur confirme son retrait avec son code PIN, comme un distributeur", async () => {
    const l = await compte("livreur");
    await adminDb().doc(`wallets/${l.uid}`).set({ uid: l.uid, solde: 20000, bloque: 0, dette: 0, pays: "Burkina Faso" });
    expect(await codeErreur(l.appeler("demanderRetrait", retrait()))).toBe("functions/permission-denied");
    expect(await codeErreur(l.appeler("demanderRetrait", retrait({ pin: "4827" })))).toBe("functions/failed-precondition");
    await l.appeler("definirPin", { pin: "4827" });
    expect(await codeErreur(l.appeler("demanderRetrait", retrait({ pin: "4828" })))).toBe("functions/permission-denied");
    expect((await adminDb().doc(`wallets/${l.uid}`).get()).data()).toMatchObject({ solde: 20000, bloque: 0 });
    expect((await l.appeler("demanderRetrait", retrait({ pin: "4827" }))).statut).toBe("en_attente");
  });
});

describe("code PIN", () => {
  it("les codes les plus devinés sont refusés", async () => {
    const u = await compte("fbo");
    for (const pin of ["0000", "1234", "9876"]) {
      expect(await codeErreur(u.appeler("definirPin", { pin }))).toBe("functions/invalid-argument");
    }
    expect(await codeErreur(u.appeler("definirPin", { pin: "4827" }))).toBe("aucune erreur");
  });

  it("le blocage s'allonge à chaque série de faux codes, et le bon code le remet à zéro", async () => {
    const u = await compte("livreur");
    await u.appeler("definirPin", { pin: "4827" });
    const ref = adminDb().doc(`userSecrets/${u.uid}`);
    const serie = async () => {
      for (let i = 0; i < 5; i++) await u.appeler("verifierPin", { pin: "7391" });
      return ((await ref.get()).data()!.bloqueJusqua.toMillis() - Date.now()) / 60000;
    };
    expect(await serie()).toBeLessThan(16);
    await ref.update({ bloqueJusqua: null });
    expect(await serie()).toBeGreaterThan(50);
    await ref.update({ bloqueJusqua: null });
    await adminDb().doc(`limitesDebit/${u.uid}`).delete();
    await u.appeler("verifierPin", { pin: "4827" });
    expect((await ref.get()).data()!.blocages).toBe(0);
  });
});

describe("codes email : un attaquant aux nombreuses adresses IP", () => {
  // Tous les tests partagent la même adresse IP locale : ses compteurs repartent de zéro.
  beforeEach(async () => {
    const docs = await adminDb().collection("limitesDebit").listDocuments();
    await Promise.all(docs.filter((d) => /^(ip|codes)_/.test(d.id)).map((d) => d.delete()));
  });
  const dernierCode = async (email: string) => {
    const mails = (await adminDb().collection("mail").where("to", "==", email).get()).docs.map((d) => d.data());
    return /(\d{6})/.exec(String(mails.sort((a, b) => b.creeLe.toMillis() - a.creeLe.toMillis())[0].message.subject))![1];
  };
  async function connecter(email: string) {
    const tel = await appareil();
    const { demande } = await tel("demanderCodeEmail", { email });
    const r = await tel("verifierCodeEmail", { email, demande, code: await dernierCode(email) });
    return { tel, secret: String(r.appareil ?? "") };
  }

  it("il ne prive pas de ses codes un téléphone déjà connecté à cette adresse", async () => {
    const email = `awa.${randomUUID().slice(0, 8)}@gmail.com`;
    const { tel, secret } = await connecter(email);
    // Les plafonds communs sont atteints par l'attaquant.
    await compteur("email", email).set(plein("demanderCodeEmailAdresse", 40));
    await adminDb().doc("limitesDebit/codes_adresses_connues").set(plein("demanderCodeEmailConnus", 100));
    expect(await codeErreur(tel("demanderCodeEmail", { email }))).toBe("functions/resource-exhausted");
    const { demande } = await tel("demanderCodeEmail", { email, appareil: secret });
    const r = await tel("verifierCodeEmail", { email, demande, code: await dernierCode(email), appareil: secret });
    expect(r.jeton).toBeTruthy();
    expect(r.appareil).toBe(secret);
    // Ses propres limites restent : pas de deuxième code dans la minute.
    expect(await codeErreur(tel("demanderCodeEmail", { email, appareil: secret }))).toBe("functions/resource-exhausted");
  });

  it("le secret d'un appareil ne vaut que pour son adresse, et rien n'est gardé en clair", async () => {
    const email = `awa.${randomUUID().slice(0, 8)}@gmail.com`;
    const { secret } = await connecter(email);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await adminDb().doc(`appareilsReconnus/${secret}`).get()).exists).toBe(false);
    const autre = `issa.${randomUUID().slice(0, 8)}@gmail.com`;
    await compteur("email", autre).set(plein("demanderCodeEmailAdresse", 40));
    expect(await codeErreur((await appareil())("demanderCodeEmail", { email: autre, appareil: secret }))).toBe("functions/resource-exhausted");
  });

  it("il n'épuise pas les emails du jour en visant des comptes existants", async () => {
    const email = `awa.${randomUUID().slice(0, 8)}@gmail.com`;
    await getAuthAdmin().createUser({ email, emailVerified: true });
    await adminDb().doc("limitesDebit/codes_adresses_connues").set(plein("demanderCodeEmailConnus", 100));
    expect(await codeErreur((await appareil())("demanderCodeEmail", { email }))).toBe("functions/resource-exhausted");
    expect((await adminDb().collection("mail").where("to", "==", email).get()).size).toBe(0);
  });

  it("un compte supprimé ne laisse pas d'appareil reconnu", async () => {
    const email = `awa.${randomUUID().slice(0, 8)}@gmail.com`;
    await connecter(email);
    const { uid } = await getAuthAdmin().getUserByEmail(email);
    await adminDb().doc(`users/${uid}`).set({ role: "fbo", statut: "actif", pays: "Burkina Faso" });
    const siens = adminDb().collection("appareilsReconnus").where("adresse", "==", empreinte(email));
    expect((await siens.get()).size).toBe(1);
    await (await compte("super_admin")).appeler("supprimerCompte", { uid });
    expect((await siens.get()).size).toBe(0);
  });
});

describe("espèces gardées par un livreur", () => {
  async function commandePrete(pays: string) {
    const id = randomUUID();
    await adminDb().doc(`orders/${id}`).set({
      fboId: "f", pays, statut: "prete", mode: "livraison", total: 30000, client: { nom: "X" }, adresse: "Y", lignes: [], entrepotId: "e",
    });
    return id;
  }

  it("au-delà du plafond, plus de nouvelle mission avant d'avoir remis l'argent", async () => {
    const pays = "Sénégal";
    const [operateur, l] = await Promise.all([compte("operateur", { pays }), compte("livreur", { pays })]);
    const espece = (montantEncaisse: number, especesRemises: boolean) =>
      adminDb().collection("deliveries").add({ livreurId: l.uid, pays, statut: "livree", montantEncaisse, especesRemises });
    await espece(150000, false);
    await espece(900000, true); // déjà remis
    const assigner = async () => codeErreur(operateur.appeler("assignerLivreur", { id: await commandePrete(pays), livreurId: l.uid }));
    expect(await assigner()).toBe("aucune erreur");
    const du = await espece(60000, false);
    expect(await assigner()).toBe("functions/failed-precondition");
    const { propositions } = await operateur.appeler("proposerLivreurs", { id: await commandePrete(pays) });
    expect(propositions.map((p: { livreurId: string }) => p.livreurId)).not.toContain(l.uid);
    await du.update({ especesRemises: true });
    expect(await assigner()).toBe("aucune erreur");
  });
});

describe("visiteurs sans compte", () => {
  it("ne passent pas les quiz des formations", async () => {
    await adminDb().doc("formations/anonyme").set({ titre: "Test", quiz: [{}] });
    await adminDb().doc("formationsCorrections/anonyme").set({ reponses: [0] });
    const visiteur = await appareil(true);
    expect(await codeErreur(visiteur("soumettreQuiz", { formationId: "anonyme", reponses: [0] }))).toBe("functions/permission-denied");
  });

  it("un seul appareil ne remplit pas la limite d'une boutique en changeant de session et de numéro", async () => {
    const f = await compte("fbo");
    const p = randomUUID();
    await adminDb().doc(`boutiques/${f.uid}`).set({ nom: "B" });
    await adminDb().doc(`products/${p}`).set({ nom: "Aloe", reference: "1", prix: 1000, actif: true });
    const resultats: string[] = [];
    for (let i = 0; i < 13; i++) {
      const visiteur = await appareil(true);
      resultats.push(await codeErreur(visiteur("commanderEnBoutique", {
        boutiqueId: f.uid, clientNom: "Faux", clientTelephone: String(Math.floor(1e7 + Math.random() * 8e7)), quartier: "Q", lignes: [{ produitId: p, quantite: 1 }],
      })));
    }
    expect(resultats.filter((r) => r === "aucune erreur").length).toBe(12);
    expect(resultats[12]).toBe("functions/resource-exhausted");
  });
});

describe("chaque pays reste chez lui", () => {
  const CI = "Côte d'Ivoire";

  it("un livreur en mission ne change ni de pays ni de rôle avant d'avoir fini", async () => {
    const sa = await compte("super_admin");
    const l = await compte("livreur");
    const mission = adminDb().doc(`deliveries/${randomUUID()}`);
    await mission.set({ livreurId: l.uid, pays: "Burkina Faso", statut: "assignee" });
    expect(await codeErreur(sa.appeler("definirPays", { uid: l.uid, pays: CI }))).toBe("functions/failed-precondition");
    expect(await codeErreur(sa.appeler("definirRole", { uid: l.uid, role: "fbo" }))).toBe("functions/failed-precondition");
    await mission.update({ statut: "livree", especesRemises: false });
    expect(await codeErreur(sa.appeler("definirPays", { uid: l.uid, pays: CI }))).toBe("functions/failed-precondition");
    await mission.update({ especesRemises: true });
    await sa.appeler("definirPays", { uid: l.uid, pays: CI });
    expect((await getAuthAdmin().getUser(l.uid)).customClaims?.pays).toBe(CI);
  });

  it("un nouvel administrateur prend le pays de sa fiche, pas un ancien pays", async () => {
    const sa = await compte("super_admin");
    const f = await compte("fbo", { pays: CI });
    await getAuthAdmin().setCustomUserClaims(f.uid, { role: "fbo", pays: "Burkina Faso" });
    await sa.appeler("definirRole", { uid: f.uid, role: "admin" });
    expect((await getAuthAdmin().getUser(f.uid)).customClaims).toMatchObject({ role: "admin", pays: CI });
  });
});
