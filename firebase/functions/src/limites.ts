import { logger } from "firebase-functions";
import { CallableRequest, CallableOptions, HttpsError, onCall } from "firebase-functions/v2/https";
import { db } from "./commun.js";
import { exigerCompteAJour } from "./compte.js";
import { exigerHorsMaintenance } from "./maintenance.js";

/**
 * Limitation du débit par utilisateur : l'équivalent, pour Firebase, d'un reverse proxy qui filtre
 * les rafales. Google absorbe déjà les attaques massives ; ici, on empêche un seul compte d'inonder
 * le serveur (volontairement ou par un bug), sans gêner les autres.
 *
 * Fenêtre fixe : au plus `max` appels par `fenetreS` secondes pour une action donnée, et au plus
 * TOTAL appels par minute toutes actions confondues. Un appel refusé ne touche à aucune donnée.
 */
interface Limite {
  max: number;
  fenetreS: number;
}

const PAR_DEFAUT: Limite = { max: 30, fenetreS: 60 };
const TOTAL: Limite = { max: 120, fenetreS: 60 };

export const LIMITES: Record<string, Limite> = {
  // Connexion et sécurité : peu d'appels légitimes, beaucoup d'intérêt pour un attaquant.
  initialiserProfil: { max: 10, fenetreS: 60 },
  definirPin: { max: 5, fenetreS: 600 },
  verifierPin: { max: 10, fenetreS: 600 },
  // Code de connexion par email (codeEmail.ts) : par appareil, puis pour un même appareil et une même
  // adresse, puis par adresse tous appareils confondus (contre la recherche du code), puis au total du
  // jour, adresses sans compte et avec compte à part. Un appareil déjà connecté à cette adresse n'est
  // freiné par aucun de ces plafonds communs : il a les siens, donc personne ne peut lui couper ses codes.
  // Brevo gratuit envoie 300 emails par jour : 150 + 100, le reste est gardé pour les appareils reconnus.
  // À relever avec la formule Brevo quand le nombre d'utilisateurs grandit.
  demanderCodeEmailAppareil: { max: 15, fenetreS: 900 },
  demanderCodeEmailRenvoi: { max: 1, fenetreS: 60 },
  demanderCodeEmailCouple: { max: 3, fenetreS: 900 },
  demanderCodeEmailCoupleJour: { max: 10, fenetreS: 86400 },
  demanderCodeEmailAdresse: { max: 40, fenetreS: 86400 },
  demanderCodeEmailNouveaux: { max: 150, fenetreS: 86400 },
  demanderCodeEmailConnus: { max: 100, fenetreS: 86400 },
  verifierCodeEmailAppareil: { max: 30, fenetreS: 900 },
  // Commandes du distributeur.
  creerCommande: { max: 10, fenetreS: 60 },
  modifierCommande: { max: 20, fenetreS: 60 },
  annulerCommande: { max: 20, fenetreS: 60 },
  importerVentes: { max: 3, fenetreS: 600 },
  envoyerMessage: { max: 30, fenetreS: 60 },
  monEquipe: { max: 20, fenetreS: 60 },
  soumettreKyc: { max: 5, fenetreS: 600 },
  // Empêche de deviner les réponses d'un quiz par essais en rafale.
  soumettreQuiz: { max: 10, fenetreS: 600 },
  // Boutique publique : un appareil ne peut pas inonder un distributeur de fausses commandes.
  commanderEnBoutique: { max: 5, fenetreS: 600 },
  // La session anonyme se renouvelle sans effort : on limite aussi par boutique et par numéro du client.
  // Par adresse IP aussi, mais boutique par boutique et largement : derrière les opérateurs mobiles,
  // beaucoup de clients partagent la même. Un seul appareil ne remplit donc pas la limite de la boutique.
  commandesBoutiqueParAppareil: { max: 12, fenetreS: 3600 },
  commandesRecuesBoutique: { max: 30, fenetreS: 3600 },
  commandesBoutiqueParNumero: { max: 10, fenetreS: 3600 },
  // Administration : un centre d'appel enchaîne beaucoup d'actions, on reste large.
  avancerCommande: { max: 60, fenetreS: 60 },
  ajusterStock: { max: 60, fenetreS: 60 },
  confirmerRetour: { max: 60, fenetreS: 60 },
  inviterPersonnel: { max: 20, fenetreS: 600 },
  // Wallet : l'argent attire les abus, les limites sont serrées.
  demarrerDepot: { max: 10, fenetreS: 600 },
  confirmerDepotSimule: { max: 20, fenetreS: 600 },
  demanderRetrait: { max: 5, fenetreS: 600 },
  deciderRetrait: { max: 60, fenetreS: 60 },
  ajusterWallet: { max: 20, fenetreS: 600 },
  demanderPaiementLivraison: { max: 10, fenetreS: 600 },
  confirmerPaiementSimule: { max: 20, fenetreS: 600 },
  confirmerRemiseEspeces: { max: 60, fenetreS: 60 },
  verifierPaiement: { max: 20, fenetreS: 600 },
  declarerPaiement: { max: 10, fenetreS: 600 },
  // Siège : un correspondant scanne beaucoup de reçus d'affilée.
  lireRecu: { max: 120, fenetreS: 60 },
  deposerLotsAuSiege: { max: 30, fenetreS: 60 },
  validerLotSiege: { max: 120, fenetreS: 60 },
  deciderDeclaration: { max: 120, fenetreS: 60 },
  confirmerRemboursement: { max: 60, fenetreS: 60 },
};

interface Compteur {
  debut: number;
  nombre: number;
}

/** Retourne le compteur mis à jour, ou le nombre de secondes à attendre si la limite est atteinte. */
function compter(c: Compteur | undefined, limite: Limite, maintenant: number) {
  if (!c || maintenant - c.debut >= limite.fenetreS * 1000) return { suivant: { debut: maintenant, nombre: 1 } };
  if (c.nombre >= limite.max) {
    return { attente: Math.ceil((c.debut + limite.fenetreS * 1000 - maintenant) / 1000) };
  }
  return { suivant: { debut: c.debut, nombre: c.nombre + 1 } };
}

export async function limiterDebit(uid: string, action: string, maintenant = Date.now()) {
  const ref = db.doc(`limitesDebit/${uid}`);
  const attente = await db.runTransaction(async (tx) => {
    const compteurs = ((await tx.get(ref)).data() ?? {}) as Record<string, Compteur>;
    const pourAction = compter(compteurs[action], LIMITES[action] ?? PAR_DEFAUT, maintenant);
    const total = compter(compteurs._total, TOTAL, maintenant);
    const refus = pourAction.attente ?? total.attente;
    if (refus !== undefined) return refus;
    tx.set(ref, { [action]: pourAction.suivant, _total: total.suivant }, { merge: true });
    return 0;
  });

  if (attente > 0) {
    logger.warn("Limite de requêtes atteinte", { uid, action, attente });
    throw new HttpsError(
      "resource-exhausted",
      `Trop de demandes en peu de temps. Réessayez dans ${attente} seconde${attente > 1 ? "s" : ""}.`,
      { attente },
    );
  }
}

/** onCall avec limitation du débit : à utiliser pour toute fonction appelable depuis les applications. */
export function onAppel<T>(
  nom: string,
  options: CallableOptions,
  traiter: (req: CallableRequest<unknown>) => Promise<T>,
) {
  return onCall(options, async (req) => {
    // Sans connexion, la fonction refuse elle-même l'appel aussitôt : rien à compter.
    if (req.auth) {
      await limiterDebit(req.auth.uid, nom);
      await exigerCompteAJour(req.auth.uid, req.auth.token, nom);
      await exigerHorsMaintenance(String(req.auth.token.role ?? ""));
    }
    return traiter(req);
  });
}
