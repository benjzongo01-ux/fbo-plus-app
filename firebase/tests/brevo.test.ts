import { describe, expect, it } from "vitest";
import { envoyerParBrevo } from "../functions/src/brevo";

const courrier = { to: "awa@example.com", message: { subject: "Code", text: "123456", html: "<b>123456</b>" } };
const repond = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;

describe("envoi des emails par Brevo", () => {
  it("envoie l'expéditeur, le destinataire et le message attendus", async () => {
    let url = "";
    let init: RequestInit = {};
    const requete = (async (u: string, i: RequestInit) => {
      url = u;
      init = i;
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    expect(await envoyerParBrevo(courrier, "cle", "no-reply@example.com", requete)).toEqual({ ok: true });
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((init.headers as Record<string, string>)["api-key"]).toBe("cle");
    expect(JSON.parse(String(init.body))).toEqual({
      sender: { name: "FBO+", email: "no-reply@example.com" },
      to: [{ email: "awa@example.com" }],
      subject: "Code",
      textContent: "123456",
      htmlContent: "<b>123456</b>",
    });
  });

  it("ne retente que les pannes passagères", async () => {
    expect(await envoyerParBrevo(courrier, "c", "e", repond(401))).toEqual({ ok: false, definitif: true, statut: 401 });
    expect(await envoyerParBrevo(courrier, "c", "e", repond(429))).toEqual({ ok: false, definitif: false, statut: 429 });
    expect(await envoyerParBrevo(courrier, "c", "e", repond(503))).toEqual({ ok: false, definitif: false, statut: 503 });
    const coupure = (async () => { throw new Error("réseau"); }) as unknown as typeof fetch;
    expect(await envoyerParBrevo(courrier, "c", "e", coupure)).toEqual({ ok: false, definitif: false, statut: 0 });
  });
});
