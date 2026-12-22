import { logger } from "firebase-functions";
import { defineSecret, defineString } from "firebase-functions/params";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { envoyerParBrevo, type Courrier } from "./brevo.js";
import { MAX_INSTANCES } from "./commun.js";

const BREVO_API_KEY = defineSecret("BREVO_API_KEY");
/** Adresse d'expédition validée dans Brevo (firebase/functions/.env.fbo-plus). */
const EMAIL_EXPEDITEUR = defineString("EMAIL_EXPEDITEUR", { default: "" });

/** Un code de connexion vaut 10 minutes : l'envoyer plus tard ne sert à rien. */
const PERIME_MS = 10 * 60 * 1000;

/**
 * Envoie les emails déposés dans « mail » (codes de connexion), puis efface le document : il contient
 * le code en clair. Une panne passagère est retentée par Firebase jusqu'à la péremption du code.
 * Sur les émulateurs rien ne part : le code s'affiche dans le journal des fonctions.
 */
export const envoyerEmail = onDocumentCreated(
  { document: "mail/{id}", region: "europe-west1", maxInstances: MAX_INSTANCES, secrets: [BREVO_API_KEY], retry: true },
  async (evenement) => {
    if (process.env.FUNCTIONS_EMULATOR === "true") return;
    const ref = evenement.data?.ref;
    if (!ref) return;
    const instantane = await ref.get();
    if (!instantane.exists) return; // déjà envoyé lors d'un passage précédent
    if (Date.now() - Date.parse(evenement.time) > PERIME_MS) {
      logger.error("Email abandonné : code périmé avant l'envoi", { id: ref.id });
      await ref.delete();
      return;
    }

    const expediteur = EMAIL_EXPEDITEUR.value();
    if (!expediteur) logger.error("EMAIL_EXPEDITEUR n'est pas réglé : aucun email ne peut partir.");
    const resultat = await envoyerParBrevo(instantane.data() as Courrier, BREVO_API_KEY.value(), expediteur);
    if (!resultat.ok && !resultat.definitif) {
      throw new Error(`Envoi d'email à retenter (statut ${resultat.statut})`);
    }
    // Ni l'adresse ni le code dans les journaux.
    if (!resultat.ok) logger.error("Email refusé par Brevo", { id: ref.id, statut: resultat.statut });
    await ref.delete();
  },
);
