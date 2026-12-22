import { adresseAppareil } from "../functions/src/codeEmail";
import { createHash, randomUUID } from "node:crypto";
import { deleteApp, initializeApp as initClient } from "firebase/app";
import { connectAuthEmulator, getAuth as getClientAuth, signInWithCustomToken, signInWithEmailAndPassword } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PROJET = "demo-fbo-plus";
const REGION = "europe-west1";
const applis: ReturnType<typeof initClient>[] = [];
let numero = 10000000;

beforeAll(() => {
  if (getApps().length === 0) initializeApp({ projectId: PROJET });
});

afterAll(async () => {
  await Promise.all(applis.map((a) => deleteApp(a)));
});

const telephone = () => `+2267${++numero}`;

/** Compte de test : téléphone par défaut, ou adresse email (Google ou email confirmé si emailVerifie). */
async function compte(role?: string, avecTelephone = true, email?: string, emailVerifie = true) {
  const uid = randomUUID();
  await getAuth().createUser({
    uid,
    ...(avecTelephone ? { phoneNumber: telephone() } : {}),
    ...(email ? { email, emailVerified: emailVerifie } : {}),
  });
  if (role) await getAuth().setCustomUserClaims(uid, role === "fbo" ? { role } : { role, pays: "Burkina Faso" });
  if (role) await getFirestore().doc(`users/${uid}`).set({ role, statut: "actif", pays: "Burkina Faso" }, { merge: true });

  const app = initClient({ apiKey: "demo", projectId: PROJET }, uid);
  applis.push(app);
  const auth = getClientAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  await signInWithCustomToken(auth, await getAuth().createCustomToken(uid));
  const functions = getFunctions(app, REGION);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);

  return {
    uid,
    appeler: async (nom: string, data: unknown = {}) =>
      (await httpsCallable(functions, nom)(data)).data as Record<string, any>,
  };
}

const codeErreur = (p: Promise<unknown>) =>
  p.then(
    () => "aucune erreur",
    (e: { code: string }) => e.code,
  );

describe("initialiserProfil", () => {
  it("crée un compte fbo avec un numéro vérifié, sans doublon", async () => {
    const u = await compte();
    expect(await u.appeler("initialiserProfil")).toEqual({ role: "fbo", aPin: false });
    expect(await u.appeler("initialiserProfil")).toEqual({ role: "fbo", aPin: false });

    const profil = await getFirestore().doc(`users/${u.uid}`).get();
    expect(profil.data()?.role).toBe("fbo");
    expect((await getAuth().getUser(u.uid)).customClaims?.role).toBe("fbo");
  });

  it("refuse un compte sans Google, email ni téléphone", async () => {
    const u = await compte(undefined, false);
    expect(await codeErreur(u.appeler("initialiserProfil"))).toBe("functions/failed-precondition");
  });

  it("un nouveau compte Google ou email devient distributeur", async () => {
    const u = await compte(undefined, false, `awa.${randomUUID()}@gmail.com`);
    expect(await u.appeler("initialiserProfil")).toEqual({ role: "fbo", aPin: false });
  });

  it("conserve le rôle d'un compte interne", async () => {
    const u = await compte("livreur");
    expect((await u.appeler("initialiserProfil")).role).toBe("livreur");
  });
});

describe("definirRole", () => {
  it("un FBO ne peut pas se donner ni donner un rôle", async () => {
    const fbo = await compte("fbo");
    const cible = await compte("fbo");
    expect(await codeErreur(fbo.appeler("definirRole", { uid: fbo.uid, role: "super_admin" }))).toBe(
      "functions/permission-denied",
    );
    expect(await codeErreur(fbo.appeler("definirRole", { uid: cible.uid, role: "admin" }))).toBe(
      "functions/permission-denied",
    );
  });

  it("seul le super admin attribue un rôle, avec journalisation", async () => {
    const admin = await compte("admin");
    const sa = await compte("super_admin");
    const cible = await compte("fbo");
    expect(await codeErreur(admin.appeler("definirRole", { uid: cible.uid, role: "operateur" }))).toBe(
      "functions/permission-denied",
    );
    await sa.appeler("definirRole", { uid: cible.uid, role: "operateur" });

    expect((await getAuth().getUser(cible.uid)).customClaims?.role).toBe("operateur");
    const journal = await getFirestore()
      .collection("auditLogs")
      .where("cibleId", "==", cible.uid)
      .where("action", "==", "role_modifie")
      .get();
    expect(journal.size).toBe(1);
    expect(journal.docs[0].data().auteurId).toBe(sa.uid);
  });

  it("un admin ne promeut pas en admin et ne rétrograde pas un admin", async () => {
    const admin = await compte("admin");
    const cible = await compte("fbo");
    const autreAdmin = await compte("admin");
    expect(await codeErreur(admin.appeler("definirRole", { uid: cible.uid, role: "admin" }))).toBe(
      "functions/permission-denied",
    );
    expect(await codeErreur(admin.appeler("definirRole", { uid: autreAdmin.uid, role: "fbo" }))).toBe(
      "functions/permission-denied",
    );
  });

  it("un super_admin nomme un admin mais ne change pas son propre rôle", async () => {
    const sa = await compte("super_admin");
    const cible = await compte("fbo");
    await sa.appeler("definirRole", { uid: cible.uid, role: "admin" });
    expect((await getAuth().getUser(cible.uid)).customClaims?.role).toBe("admin");
    expect(await codeErreur(sa.appeler("definirRole", { uid: sa.uid, role: "fbo" }))).toBe(
      "functions/permission-denied",
    );
  });

  it("refuse un rôle inconnu", async () => {
    const sa = await compte("super_admin");
    const cible = await compte("fbo");
    expect(await codeErreur(sa.appeler("definirRole", { uid: cible.uid, role: "pirate" }))).toBe(
      "functions/invalid-argument",
    );
  });
});

describe("inviterPersonnel", () => {
  const adresse = () => `issa.${randomUUID()}@gmail.com`;

  it("seul le super admin invite ; l'invité reçoit son rôle à sa première connexion Google", async () => {
    const sa = await compte("super_admin");
    const admin = await compte("admin");
    const fbo = await compte("fbo");
    const email = adresse();
    const data = { email: email.toUpperCase(), nom: "Issa", role: "livreur", pays: "Côte d'Ivoire" };

    expect(await codeErreur(fbo.appeler("inviterPersonnel", data))).toBe("functions/permission-denied");
    expect(await codeErreur(admin.appeler("inviterPersonnel", data))).toBe("functions/permission-denied");
    expect(await sa.appeler("inviterPersonnel", data)).toMatchObject({ invitation: true });

    const invite = await compte(undefined, false, email);
    expect((await invite.appeler("initialiserProfil")).role).toBe("livreur");
    const claims = (await getAuth().getUser(invite.uid)).customClaims;
    expect(claims).toMatchObject({ role: "livreur", pays: "Côte d'Ivoire" });
    expect((await getFirestore().doc(`users/${invite.uid}`).get()).data()).toMatchObject({ nom: "Issa", pays: "Côte d'Ivoire" });
    expect((await getFirestore().doc(`invitations/${email}`).get()).exists).toBe(false);
  });

  it("l'admin et Delivery refusent une adresse non invitée sans créer de compte", async () => {
    const u = await compte(undefined, false, `inconnu.${randomUUID()}@gmail.com`);
    expect(await codeErreur(u.appeler("initialiserProfil", { personnel: true }))).toBe("functions/permission-denied");
    expect((await getAuth().getUser(u.uid)).customClaims?.role).toBeUndefined();
    expect((await getFirestore().doc(`users/${u.uid}`).get()).exists).toBe(false);
  });

  it("une adresse invitée mais non confirmée n'obtient rien, l'invitation reste", async () => {
    const sa = await compte("super_admin");
    const email = adresse();
    await sa.appeler("inviterPersonnel", { email, nom: "Usurpateur ?", role: "admin", pays: "Burkina Faso" });
    const faux = await compte(undefined, false, email, false);
    expect(await codeErreur(faux.appeler("initialiserProfil"))).toBe("functions/failed-precondition");
    expect((await getAuth().getUser(faux.uid)).customClaims?.role).toBeUndefined();
    expect((await getFirestore().doc(`invitations/${email}`).get()).exists).toBe(true);
  });

  it("un compte existant dont l'adresse n'est pas prouvée ne reçoit pas le rôle ; l'invitation attend la preuve", async () => {
    const sa = await compte("super_admin");
    // Compte créé d'avance par un tiers, adresse non vérifiée, sans rôle.
    const email = adresse();
    const tiers = await compte(undefined, false, email, false);
    expect(await sa.appeler("inviterPersonnel", { email, nom: "Awa", role: "admin", pays: "Burkina Faso" }))
      .toMatchObject({ invitation: true, compteNonVerifie: true });
    expect((await getAuth().getUser(tiers.uid)).customClaims?.role).toBeUndefined();
    expect(await codeErreur(tiers.appeler("initialiserProfil"))).toBe("functions/failed-precondition");
    // Le propriétaire prouve ensuite l'adresse : l'invitation s'applique.
    await getAuth().updateUser(tiers.uid, { emailVerified: true });
    expect((await tiers.appeler("initialiserProfil")).role).toBe("admin");

    // Distributeur dont l'adresse n'est pas prouvée : il reste distributeur jusqu'à la preuve.
    const email2 = adresse();
    const fbo = await compte("fbo", false, email2, false);
    expect(await sa.appeler("inviterPersonnel", { email: email2, nom: "Issa", role: "operateur", pays: "Burkina Faso" }))
      .toMatchObject({ invitation: true });
    expect((await fbo.appeler("initialiserProfil")).role).toBe("fbo");
    await getAuth().updateUser(fbo.uid, { emailVerified: true });
    expect((await fbo.appeler("initialiserProfil")).role).toBe("operateur");
    expect((await getAuth().getUser(fbo.uid)).customClaims).toMatchObject({ role: "operateur", pays: "Burkina Faso" });
    expect((await getFirestore().doc(`users/${fbo.uid}`).get()).data()).toMatchObject({ role: "operateur", nom: "Issa" });
  });

  it("une adresse qui a déjà un compte reçoit le rôle aussitôt ; adresse et rôle sont vérifiés", async () => {
    const sa = await compte("super_admin");
    const email = adresse();
    const existant = await compte("fbo", false, email);
    const r = await sa.appeler("inviterPersonnel", { email, nom: "Awa", role: "operateur", pays: "Burkina Faso" });
    expect(r).toMatchObject({ uid: existant.uid, invitation: false });
    expect((await getAuth().getUser(existant.uid)).customClaims?.role).toBe("operateur");
    expect(await codeErreur(sa.appeler("inviterPersonnel", { email: "pas-une-adresse", nom: "X", role: "livreur", pays: "Burkina Faso" }))).toBe(
      "functions/invalid-argument",
    );
    expect(await codeErreur(sa.appeler("inviterPersonnel", { email: adresse(), nom: "X", role: "fbo", pays: "Burkina Faso" }))).toBe(
      "functions/invalid-argument",
    );
  });
});

describe("PIN", () => {
  it("vérifie le bon PIN et ne stocke jamais le PIN en clair", async () => {
    const u = await compte("fbo");
    await u.appeler("definirPin", { pin: "4827" });

    expect((await u.appeler("verifierPin", { pin: "4827" })).valide).toBe(true);
    const secret = (await getFirestore().doc(`userSecrets/${u.uid}`).get()).data();
    expect(JSON.stringify(secret)).not.toContain("4827");
    expect((await u.appeler("initialiserProfil")).aPin).toBe(true);
  });

  it("refuse un PIN mal formé", async () => {
    const u = await compte("fbo");
    expect(await codeErreur(u.appeler("definirPin", { pin: "12" }))).toBe(
      "functions/invalid-argument",
    );
  });

  it("bloque le compte après 5 échecs, même avec le bon PIN", async () => {
    const u = await compte("fbo");
    await u.appeler("definirPin", { pin: "4827" });

    for (let restants = 4; restants >= 0; restants--) {
      expect(await u.appeler("verifierPin", { pin: "0000" })).toEqual({
        valide: false,
        essaisRestants: restants,
      });
    }
    expect(await codeErreur(u.appeler("verifierPin", { pin: "4827" }))).toBe(
      "functions/resource-exhausted",
    );
  });

  // L'émulateur ne vérifie pas la signature : ce jeton simule une connexion datant d'une heure.
  async function definirPinSessionAncienne(uid: string, data: unknown) {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const maintenant = Math.floor(Date.now() / 1000);
    const jeton = [
      b64({ alg: "none", typ: "JWT" }),
      b64({
        iss: `https://securetoken.google.com/${PROJET}`,
        aud: PROJET,
        sub: uid,
        user_id: uid,
        iat: maintenant,
        exp: maintenant + 3600,
        auth_time: maintenant - 3600,
      }),
      "",
    ].join(".");

    const reponse = await fetch(`http://127.0.0.1:5001/${PROJET}/${REGION}/definirPin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jeton}` },
      body: JSON.stringify({ data }),
    });
    return ((await reponse.json()) as { error?: { status?: string } }).error?.status;
  }

  it("une session ancienne ne remplace pas le PIN sans le PIN actuel", async () => {
    const u = await compte("fbo");
    await u.appeler("definirPin", { pin: "4827" });

    expect(await definirPinSessionAncienne(u.uid, { pin: "1234" })).toBe("FAILED_PRECONDITION");
    expect(await definirPinSessionAncienne(u.uid, { pin: "1234", pinActuel: "0000" })).toBe(
      "PERMISSION_DENIED",
    );
    expect((await u.appeler("verifierPin", { pin: "4827" })).valide).toBe(true);
  });

  it("une session ancienne remplace le PIN avec le bon PIN actuel", async () => {
    const u = await compte("fbo");
    await u.appeler("definirPin", { pin: "4827" });

    expect(await definirPinSessionAncienne(u.uid, { pin: "1234", pinActuel: "4827" })).toBeUndefined();
    expect((await u.appeler("verifierPin", { pin: "1234" })).valide).toBe(true);
  });
});

describe("connexion par code email (sans mot de passe)", () => {
  const adresse = () => `awa.${randomUUID().slice(0, 8)}@gmail.com`;

  /** Appareil pas encore connecté. */
  function appareil() {
    const app = initClient({ apiKey: "demo", projectId: PROJET }, `appareil-${randomUUID()}`);
    applis.push(app);
    const auth = getClientAuth(app);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    const functions = getFunctions(app, REGION);
    connectFunctionsEmulator(functions, "127.0.0.1", 5001);
    return {
      auth,
      appeler: async (nom: string, data: unknown = {}) =>
        (await httpsCallable(functions, nom)(data)).data as Record<string, any>,
    };
  }

  /** Le code du dernier email envoyé à cette adresse (collection lue par l'extension d'envoi). */
  async function dernierCode(email: string) {
    const mails = (await getFirestore().collection("mail").where("to", "==", email).get()).docs
      .map((d) => d.data())
      .sort((a, b) => b.creeLe.toMillis() - a.creeLe.toMillis());
    return /(\d{6})/.exec(String(mails[0]?.message?.subject))![1];
  }

  it("crée le compte au premier code, puis le profil distributeur ; un code ne sert qu'une fois", async () => {
    const tel = appareil();
    const email = adresse();
    const { demande, envoye } = await tel.appeler("demanderCodeEmail", { email: ` ${email.toUpperCase()} ` });
    expect(envoye).toBe(true);
    const code = await dernierCode(email);
    const { jeton } = await tel.appeler("verifierCodeEmail", { email, demande, code });
    await signInWithCustomToken(tel.auth, jeton);
    expect(await tel.appeler("initialiserProfil")).toEqual({ role: "fbo", aPin: false });
    expect((await getAuth().getUserByEmail(email)).emailVerified).toBe(true);
    expect(await codeErreur(tel.appeler("verifierCodeEmail", { email, demande, code }))).toBe("functions/deadline-exceeded");
  });

  it("5 faux codes au plus, puis le code est détruit", async () => {
    const tel = appareil();
    const email = adresse();
    const { demande } = await tel.appeler("demanderCodeEmail", { email });
    const code = await dernierCode(email);
    const faux = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    for (let i = 0; i < 5; i++) {
      expect(await codeErreur(tel.appeler("verifierCodeEmail", { email, demande, code: faux }))).toBe("functions/permission-denied");
    }
    expect(await codeErreur(tel.appeler("verifierCodeEmail", { email, demande, code }))).toBe("functions/deadline-exceeded");
  });

  it("un code expiré ne sert plus ; pas de nouveau code avant 60 secondes", async () => {
    const tel = appareil();
    const email = adresse();
    const { demande } = await tel.appeler("demanderCodeEmail", { email });
    expect(await codeErreur(tel.appeler("demanderCodeEmail", { email }))).toBe("functions/resource-exhausted");
    const cle = createHash("sha256").update(demande).digest("hex");
    await getFirestore().doc(`codesEmail/${cle}`).update({ expire: Date.now() - 1000 });
    const code = await dernierCode(email);
    expect(await codeErreur(tel.appeler("verifierCodeEmail", { email, demande, code }))).toBe("functions/deadline-exceeded");
    expect(await codeErreur(tel.appeler("demanderCodeEmail", { email: "pas-une-adresse" }))).toBe("functions/invalid-argument");
  });

  it("un tiers ne bloque pas la connexion d'une victime, et n'utilise pas son code", async () => {
    const victime = appareil();
    const tiers = appareil();
    const email = adresse();
    const { demande } = await victime.appeler("demanderCodeEmail", { email });
    const code = await dernierCode(email);
    // Sans le numéro de demande, même le bon code est refusé, et les essais de la victime restent intacts.
    const autre = "0".repeat(32);
    for (let i = 0; i < 6; i++) {
      expect(await codeErreur(tiers.appeler("verifierCodeEmail", { email, demande: autre, code }))).toBe("functions/deadline-exceeded");
    }
    expect(await codeErreur(tiers.appeler("demanderCodeEmail", { email }))).toBe("functions/resource-exhausted");
    expect(await codeErreur(tiers.appeler("verifierCodeEmail", { email: adresse(), demande, code }))).toBe("functions/deadline-exceeded");
    expect((await victime.appeler("verifierCodeEmail", { email, demande, code })).jeton).toBeTruthy();
  });

  it("l'adresse IP retenue est celle ajoutée par Google, pas celle inventée par l'appelant", () => {
    const ip = (v: unknown) => adresseAppareil({ headers: { "x-forwarded-for": v }, socket: { remoteAddress: "9.9.9.9" } });
    expect(ip("1.1.1.1, 2.2.2.2,41.0.0.7")).toBe("41.0.0.7");
    expect(ip(["1.1.1.1", "41.0.0.7"])).toBe("41.0.0.7");
    expect(ip(undefined)).toBe("9.9.9.9");
  });

  it("retrouve le compte existant de la même adresse et applique une invitation", async () => {
    const email = adresse();
    const ancien = await getAuth().createUser({ email, emailVerified: false });
    await getFirestore().doc(`invitations/${email}`).set({ role: "livreur", pays: "Burkina Faso", nom: "Awa" });
    const tel = appareil();
    const { demande } = await tel.appeler("demanderCodeEmail", { email });
    const { jeton } = await tel.appeler("verifierCodeEmail", { email, demande, code: await dernierCode(email) });
    const { user } = await signInWithCustomToken(tel.auth, jeton);
    expect(user.uid).toBe(ancien.uid);
    expect((await tel.appeler("initialiserProfil")).role).toBe("livreur");
  });

  it("un mot de passe posé par un tiers avant la preuve de l'adresse ne sert plus", async () => {
    const email = adresse();
    // Un tiers crée d'avance un compte avec mot de passe pour l'adresse de la victime, sans la vérifier.
    const pirate = await getAuth().createUser({ email, password: "Attaquant#123", emailVerified: false });
    await getFirestore().doc(`invitations/${email}`).set({ role: "admin", pays: "Burkina Faso", nom: "Victime" });
    const tel = appareil();
    const { demande } = await tel.appeler("demanderCodeEmail", { email });
    const { jeton } = await tel.appeler("verifierCodeEmail", { email, demande, code: await dernierCode(email) });
    const { user } = await signInWithCustomToken(tel.auth, jeton);
    expect(user.uid).toBe(pirate.uid);
    expect((await tel.appeler("initialiserProfil")).role).toBe("admin");

    const apres = await getAuth().getUser(pirate.uid);
    expect(apres.emailVerified).toBe(true);
    const autre = appareil();
    expect(await codeErreur(signInWithEmailAndPassword(autre.auth, email, "Attaquant#123"))).toMatch(/^auth\//);
  });
});
