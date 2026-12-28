import { CONTACT_FROM, CAMPAIGN_FROM, CONTACT_TO, RESEND_API_KEY } from "$app/env/private";

/** Envoi d'emails via Resend (https://resend.com), partagé par le contact et les campagnes. */

import { errorMessage } from "#lib/async.ts";

import { CONTACT_EMAIL } from "#lib/contact.ts";

export { isValidEmail } from "#lib/contact.ts";

/** Expéditeur des messages de contact et des alertes : CONTACT_FROM, à défaut CAMPAIGN_FROM. */
export function contactFrom(): string | undefined {
  return CONTACT_FROM || CAMPAIGN_FROM;
}

/** Destinataire des messages de contact et des alertes : CONTACT_TO, gianni@mezzaterra.be par défaut. */
export function contactTo(): string {
  return CONTACT_TO || CONTACT_EMAIL;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Couleurs des emails, en dur : les messageries ne lisent pas les variables CSS (valeurs des tokens --mz-*). */
export const EMAIL_COLORS = {
  paper: "#e8e5de",
  card: "#f4f2ed",
  ink: "#1d2a2c",
  muted: "#66787a",
  teal: "#256169",
  tealSoft: "#5b7d7f",
} as const;

/**
 * Cadre HTML des emails : fond papier, carte centrée de 560 px qui reçoit `inner`,
 * puis `footer` (facultatif) sous la carte.
 */
export function emailLayout(
  inner: string,
  { padding = "28px", footer = "" }: { padding?: string; footer?: string } = {},
): string {
  const c = EMAIL_COLORS;
  return `<!doctype html><html lang="fr"><body style="margin:0;background:${c.paper};padding:24px 12px;font-family:Helvetica,Arial,sans-serif;color:${c.ink}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:560px;background:${c.card};border-radius:14px;padding:${padding}" cellspacing="0" cellpadding="0"><tr><td>
${inner}
</td></tr></table>${footer ? `\n${footer}` : ""}
</td></tr></table></body></html>`;
}

/** Surtitre d'un email (« Nouveau message », « Paiement en ligne »), en petites capitales. */
export function emailEyebrow(text: string): string {
  return `<p style="margin:0 0 16px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_COLORS.tealSoft}">${escapeHtml(text)}</p>`;
}

/** Délai max d'un appel à Resend : au-delà, l'envoi compte comme un échec au lieu de bloquer la route. */
const RESEND_TIMEOUT_MS = 15_000;

/** Motif lisible d'une erreur réseau, avec sa cause (« fetch failed (ECONNRESET) »), jamais vide. */
function networkFailure(e: unknown): string {
  const cause = e instanceof Error ? (e.cause as { code?: string } | undefined) : undefined;
  const message = errorMessage(e) || "Erreur réseau";
  return cause ? `${message} (${cause.code ?? String(cause)})` : message;
}

type ResendPath = "/emails" | "/emails/batch";

/**
 * POST sur l'API Resend (`/emails` ou `/emails/batch`) avec la clé du serveur : code HTTP et corps de
 * la réponse. Ne lève jamais : `status` est `null` sans réponse (erreur réseau, délai dépassé), et
 * l'email est alors peut-être parti. `idempotencyKey` : Resend ignore un second envoi de même clé (24 h).
 */
export async function resendCall(
  path: ResendPath,
  payload: unknown,
  idempotencyKey?: string,
): Promise<{ status: number | null; body: string }> {
  try {
    const res = await fetch(`https://api.resend.com${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
    /* Corps lu dans tous les cas : non consommé, il retiendrait la connexion. */
    return { status: res.status, body: await res.text() };
  } catch (e) {
    return { status: null, body: networkFailure(e) };
  }
}

/** Même envoi : motif de l'échec, quel qu'il soit, ou `null` si l'email est accepté. */
export async function resendPost(path: ResendPath, payload: unknown, idempotencyKey?: string): Promise<string | null> {
  const { status, body } = await resendCall(path, payload, idempotencyKey);
  if (status === null) return body;
  return status >= 200 && status < 300 ? null : `${status} ${body.slice(0, 200)}`.trim();
}

/**
 * Alerte interne envoyée à CONTACT_TO (paiement reçu, commande en ligne) : surtitre, montant et
 * client, paragraphes, note de bas. « sent », « disabled » (Resend non configuré) ou « failed ».
 * `idempotencyKey` : une alerte rejouée (webhook) n'est envoyée qu'une fois.
 */
export async function sendAlert(a: {
  subject: string;
  title: string;
  amount: string;
  customer: string;
  lines: string[];
  footnote?: string;
  idempotencyKey: string;
}): Promise<"sent" | "disabled" | "failed"> {
  const from = contactFrom();
  if (!RESEND_API_KEY || !from) return "disabled";
  const failure = await resendPost(
    "/emails",
    {
      from,
      to: [contactTo()],
      subject: a.subject,
      text: `${a.title} : ${a.amount} — ${a.customer}.\n\n${a.lines.join("\n")}${a.footnote ? `\n\n${a.footnote}` : ""}`,
      html: emailLayout(`${emailEyebrow(a.title)}
<p style="margin:0 0 12px;font-size:18px"><strong>${escapeHtml(a.amount)}</strong> — ${escapeHtml(a.customer)}</p>
${a.lines.map((l) => `<p style="margin:0 0 8px;line-height:1.6;font-size:15px">${escapeHtml(l)}</p>`).join("\n")}${
        a.footnote ? `\n<p style="margin:12px 0 0;font-size:13px;color:${EMAIL_COLORS.muted}">${escapeHtml(a.footnote)}</p>` : ""
      }`),
    },
    a.idempotencyKey,
  );
  if (failure) console.error(`Alerte « ${a.subject} » non envoyée : ${failure}`);
  return failure ? "failed" : "sent";
}
