/**
 * Appel au service d'envoi Brevo (API HTTP). Sans dépendance Firebase, pour être testé seul.
 */
export interface Courrier {
  to: string;
  message: { subject: string; text: string; html: string };
}

/** « definitif » : réessayer ne servirait à rien (clé refusée, adresse invalide…). */
export type ResultatEnvoi = { ok: true } | { ok: false; definitif: boolean; statut: number };

export async function envoyerParBrevo(
  courrier: Courrier,
  cle: string,
  expediteur: string,
  requete: typeof fetch = fetch,
): Promise<ResultatEnvoi> {
  let reponse: Response;
  try {
    reponse = await requete("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": cle, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { name: "FBO+", email: expediteur },
        to: [{ email: courrier.to }],
        subject: courrier.message.subject,
        textContent: courrier.message.text,
        htmlContent: courrier.message.html,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, definitif: false, statut: 0 }; // réseau ou délai dépassé
  }
  if (reponse.ok) return { ok: true };
  const passager = reponse.status === 429 || reponse.status >= 500;
  return { ok: false, definitif: !passager, statut: reponse.status };
}
