import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { type Agregateur, AGREGATEUR, ecarts, type EtatPaiement, lienSur } from "../functions/src/agregateur";
import { db } from "../functions/src/commun";
import { traiterNotification, verifierEtRegler, verifierPourUtilisateur } from "../functions/src/paiements";
import { creerPaiementLivraison } from "../functions/src/repartition";
import { creerDepot } from "../functions/src/wallet";

/*
 * Attaques sur les paiements, avec un faux agrégateur : aucune requête ne sort de l'ordinateur.
 * FUNCTIONS_EMULATOR n'est pas défini ici : le code se comporte comme en ligne.
 */
let etats: Map<string, EtatPaiement>;
let verifications: number;
let lien: string;
let panne: boolean;
let faux: Agregateur;

beforeEach(() => {
  etats = new Map();
  verifications = 0;
  lien = "https://payer.agregateur.test/abc";
  panne = false;
  faux = {
    nom: "faux",
    domaines: ["agregateur.test"],
    creer: async (d) => {
      const transactionId = randomUUID();
      etats.set(transactionId, { statut: "en_attente", reference: d.reference, montant: d.montant, devise: d.devise });
      return { transactionId, lien };
    },
    verifier: async (id) => {
      verifications++;
      if (panne) throw new Error("clé secrète dans le message");
      return etats.get(id)!;
    },
    lireReference: (c) => (typeof (c as { ref?: unknown })?.ref === "string" ? (c as { ref: string }).ref : null),
  };
});

const lire = async (chemin: string) => (await db.doc(chemin).get()).data();
const solde = async (uid: string) => Number((await lire(`wallets/${uid}`))?.solde ?? 0);
const notifier = (corps: unknown, plus: Partial<Parameters<typeof traiterNotification>[1]> = {}) =>
  traiterNotification(faux, { methode: "POST", corps, corpsBrut: Buffer.from("x"), entetes: {}, ...plus });

/** Change ce que l'agrégateur déclare pour ce paiement. */
async function declarer(reference: string, etat: Partial<EtatPaiement>) {
  const { transactionId } = (await lire(`intentionsPaiement/${reference}`))!;
  etats.set(transactionId, { ...etats.get(transactionId)!, ...etat });
}

async function depot(montant = 10000) {
  const uid = randomUUID();
  await db.doc(`users/${uid}`).set({ pays: "Burkina Faso", role: "fbo", nom: "Test" });
  const demande = { cleIdempotence: randomUUID(), montant, operateur: "Orange Money", numero: "70123456" };
  const r = (await creerDepot(uid, "fbo", demande, faux)) as { id: string; reference: string; lien: string; statut: string };
  return { uid, demande, ...r };
}

async function livraison(total = 45500) {
  const id = randomUUID();
  const livreur = randomUUID();
  await db.doc(`orders/${id}`).set({ pays: "Sénégal", fboId: "f", total });
  await db.doc(`deliveries/${id}`).set({ livreurId: livreur, statut: "en_livraison", montantAEncaisser: total });
  const demander = () => creerPaiementLivraison(livreur, { id, operateur: "Wave" }, faux) as Promise<{ reference: string; qr: string; montant: number }>;
  return { id, livreur, demander };
}

describe("sans agrégateur", () => {
  it("aucun fournisseur n'est branché : tout reste fermé", async () => {
    expect(AGREGATEUR).toBeNull();
    await expect(creerDepot("u", "fbo", { cleIdempotence: randomUUID() }, null)).rejects.toMatchObject({ code: "unavailable" });
    await expect(creerPaiementLivraison("u", { id: "x" }, null)).rejects.toMatchObject({ code: "unavailable" });
    expect(await traiterNotification(null, { methode: "POST", corps: {}, corpsBrut: Buffer.alloc(0), entetes: {} })).toBe(404);
  });
});

describe("faux paiements", () => {
  it("une fausse notification « payé » ne crédite rien", async () => {
    const d = await depot();
    expect(await notifier({ ref: d.reference, statut: "ACCEPTED", montant: 10000 })).toBe(200);
    expect(await solde(d.uid)).toBe(0);
    expect((await lire(`depots/${d.id}`))!.statut).toBe("en_attente");
  });

  it("référence inconnue, chemin piégé, mauvaise méthode, corps énorme : rien", async () => {
    expect(await notifier({ ref: `FBO-${"0".repeat(32)}` })).toBe(200);
    expect(await notifier({ ref: "../wallets/x" })).toBe(200);
    expect(await notifier({})).toBe(400);
    expect(await notifier({ ref: "x" }, { methode: "GET" })).toBe(405);
    expect(await notifier({ ref: "x" }, { corpsBrut: Buffer.alloc(20_001) })).toBe(413);
    expect(verifications).toBe(0);
  });

  it("signature fausse : refusée avant toute vérification", async () => {
    faux.signatureValide = () => false;
    const d = await depot();
    await declarer(d.reference, { statut: "confirme" });
    expect(await notifier({ ref: d.reference })).toBe(401);
    expect(await solde(d.uid)).toBe(0);
  });

  it.each([
    ["montant trop petit", { montant: 100 }],
    ["autre devise", { devise: "GNF" }],
    ["paiement d'une autre référence", { reference: `FBO-${"A".repeat(32)}` }],
    ["montant en texte", { montant: "10000" as unknown as number }],
  ])("%s : bloqué et signalé", async (_nom, ecart) => {
    const d = await depot();
    await declarer(d.reference, { statut: "confirme", ...ecart });
    expect(await verifierEtRegler(faux, d.reference)).toBe("anomalie");
    expect(await solde(d.uid)).toBe(0);
    const traces = await db.collection("auditLogs").where("action", "==", "paiement_anomalie").get();
    expect(traces.docs.some((t) => JSON.stringify(t.data()).includes(d.reference))).toBe(true);
  });

  it("personne ne peut vérifier le paiement d'un autre", async () => {
    const d = await depot();
    await expect(verifierPourUtilisateur(faux, "intrus", d.reference)).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("dépôt payé", () => {
  it("crédité une seule fois, même avec dix notifications en même temps", async () => {
    const d = await depot();
    await declarer(d.reference, { statut: "confirme" });
    const t = Date.now();
    await Promise.all(Array.from({ length: 10 }, (_, i) => verifierEtRegler(faux, d.reference, t + i * 6000)));
    await notifier({ ref: d.reference });
    expect(await solde(d.uid)).toBe(10000);
    expect((await db.collection(`wallets/${d.uid}/mouvements`).get()).size).toBe(1);
  });

  it("même demande répétée : même lien, un seul paiement ouvert", async () => {
    const d = await depot();
    const encore = await creerDepot(d.uid, "fbo", d.demande, faux);
    expect(encore).toMatchObject({ id: d.id, reference: d.reference, lien: d.lien });
    expect(etats.size).toBe(1);
  });

  it("agrégateur en panne : réessai demandé, puis crédit", async () => {
    const d = await depot();
    await declarer(d.reference, { statut: "confirme" });
    panne = true;
    expect(await notifier({ ref: d.reference })).toBe(503);
    expect(await solde(d.uid)).toBe(0);
    panne = false;
    expect(await verifierEtRegler(faux, d.reference, Date.now() + 6000)).toBe("confirme");
    expect(await solde(d.uid)).toBe(10000);
  });

  it("échec puis paiement réussi : crédité une fois ; vérifications espacées", async () => {
    const d = await depot();
    await declarer(d.reference, { statut: "echoue" });
    expect(await verifierEtRegler(faux, d.reference)).toBe("echoue");
    expect(await verifierEtRegler(faux, d.reference)).toBe("patienter");
    expect(verifications).toBe(1);
    await declarer(d.reference, { statut: "confirme" });
    expect(await verifierEtRegler(faux, d.reference, Date.now() + 6000)).toBe("confirme");
    expect(await solde(d.uid)).toBe(10000);
  });
});

describe("paiement à la livraison", () => {
  it("la commande est payée au montant exact, avec un seul lien", async () => {
    const l = await livraison();
    const p = await l.demander();
    expect(p).toMatchObject({ montant: 45500, qr: lien });
    expect((await l.demander()).reference).toBe(p.reference);
    await declarer(p.reference, { statut: "confirme" });
    expect(await verifierEtRegler(faux, p.reference)).toBe("confirme");
    expect((await lire(`orders/${l.id}`))!.paiement).toMatchObject({ statut: "confirme", montant: 45500, mode: "mobile_money" });
  });

  it.each([
    ["livraison déjà terminée en espèces", "deliveries", { statut: "livree" }],
    ["montant modifié entre-temps", "deliveries", { montantAEncaisser: 60000 }],
    ["commande déjà payée", "orders", { paiement: { statut: "confirme" } }],
  ])("%s : une personne doit trancher", async (_nom, collection, changement) => {
    const l = await livraison();
    const p = await l.demander();
    await db.doc(`${collection}/${l.id}`).update(changement);
    await declarer(p.reference, { statut: "confirme" });
    expect(await verifierEtRegler(faux, p.reference)).toBe("anomalie");
    expect((await lire(`paiements/${l.id}`))!.statut).toBe("en_attente");
    // L'argent est bien arrivé : il est inscrit une seule fois comme étant à rendre au client.
    await verifierEtRegler(faux, p.reference, Date.now() + 3_600_000);
    const fiches = await db.collection("remboursements").where("commandeId", "==", l.id).get();
    expect(fiches.docs.map((f) => f.data())).toMatchObject([{ montant: 45500, reference: p.reference, statut: "a_rembourser" }]);
  });

  it("un autre livreur ne peut pas demander le paiement", async () => {
    const l = await livraison();
    await expect(creerPaiementLivraison("intrus", { id: l.id, operateur: "Wave" }, faux)).rejects.toMatchObject({ code: "permission-denied" });
  });
});

describe("lien de paiement remplacé", () => {
  it("n'accepte que HTTPS sur le domaine de l'agrégateur", () => {
    const ok = (l: unknown) => lienSur(l, ["agregateur.test"]);
    expect(ok("https://agregateur.test/x")).toBe(true);
    expect(ok("https://payer.agregateur.test/x")).toBe(true);
    for (const l of [
      "http://agregateur.test/x", "https://pirate.test/x", "https://agregateur.test.pirate.test/x", "https://fauxagregateur.test/x",
      "https://agregateur.test@pirate.test/x", "https://u:p@agregateur.test/x", "https://agregateur.test:8443/x", "javascript:alert(1)", "", null,
    ]) expect(ok(l), String(l)).toBe(false);
  });

  it("un lien pirate n'arrive jamais au client", async () => {
    lien = "https://pirate.test/payer";
    await expect(depot()).rejects.toMatchObject({ code: "unavailable" });
    const l = await livraison();
    await expect(l.demander()).rejects.toMatchObject({ code: "unavailable" });
    expect((await lire(`paiements/${l.id}`))!.statut).toBe("echoue");
  });

  it("compare référence, montant et devise", () => {
    const a = { reference: "r", montant: 1, devise: "XOF" };
    expect(ecarts(a, { ...a, statut: "confirme" })).toEqual([]);
    expect(ecarts(a, { reference: "s", montant: 2, devise: "EUR", statut: "confirme" })).toEqual(["reference", "montant", "devise"]);
  });
});
