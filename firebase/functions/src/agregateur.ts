/**
 * Contrat entre FBO+ et un agrégateur de paiement (CinetPay, PayDunya…). Sans dépendance Firebase.
 *
 * Volontairement, ce contrat ne sait qu'encaisser : créer un paiement et relire son état. Il n'offre ni
 * virement, ni remboursement, ni retrait. Même un serveur compromis n'a donc aucun code FBO+ pour faire
 * sortir l'argent ; à compléter chez l'agrégateur en désactivant les virements par API.
 *
 * La clé secrète se déclare avec defineSecret dans le fichier du fournisseur, jamais dans le code,
 * les applications, le site, ni les journaux.
 */
export interface DemandePaiement {
  /** Référence tirée au hasard par FBO+, rendue par l'agrégateur dans l'état du paiement. */
  reference: string;
  montant: number;
  devise: string;
  description: string;
  operateur: string;
  numero: string | null;
}

export interface EtatPaiement {
  statut: "confirme" | "echoue" | "en_attente";
  reference: string;
  montant: number;
  devise: string;
}

export interface Agregateur {
  nom: string;
  /** Seuls domaines où un client peut être envoyé pour payer. */
  domaines: readonly string[];
  creer(demande: DemandePaiement): Promise<{ transactionId: string; lien: string }>;
  /** Interroge l'agrégateur, avec la clé secrète : seule source crue pour confirmer un paiement. */
  verifier(transactionId: string): Promise<EtatPaiement>;
  /** Référence FBO+ contenue dans une notification. Le reste de la notification n'est jamais cru. */
  lireReference(corps: unknown): string | null;
  /** Signature de la notification, si l'agrégateur en fournit une. */
  signatureValide?(corpsBrut: Buffer, entetes: Record<string, unknown>): boolean;
}

/**
 * Fournisseur en service. Aucun tant que le compte marchand n'est pas ouvert : le paiement mobile
 * reste alors fermé en ligne.
 */
export const AGREGATEUR: Agregateur | null = null;

/** Le franc guinéen n'est pas le franc CFA : la Guinée reste fermée tant que ses prix ne sont pas réglés. */
const DEVISES: Record<string, string> = { "Burkina Faso": "XOF", "Côte d'Ivoire": "XOF", "Sénégal": "XOF" };
export const deviseDe = (pays: string): string | null => (Object.hasOwn(DEVISES, pays) ? DEVISES[pays] : null);

/** Lien de paiement accepté : HTTPS, sur un domaine de l'agrégateur, sans identifiants ni port caché. */
export function lienSur(lien: unknown, domaines: readonly string[]): boolean {
  if (typeof lien !== "string" || lien.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(lien);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  return domaines.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`));
}

/** Différences entre ce que FBO+ attendait et ce que l'agrégateur déclare avoir encaissé. */
export function ecarts(attendu: { reference: string; montant: number; devise: string }, recu: EtatPaiement): string[] {
  return (["reference", "montant", "devise"] as const).filter((c) => attendu[c] !== recu[c]);
}
