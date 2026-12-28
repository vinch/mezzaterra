import { createHash } from "node:crypto";
import { error } from "@sveltejs/kit";
import { createClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from "$app/env/public";
import { RESEND_API_KEY, CAMPAIGN_FROM } from "$app/env/private";
import type { RequestHandler } from "./$types";
import type { Database } from "#lib/database.types.ts";
import { EMAIL_COLORS as C, emailLayout, escapeHtml, isValidEmail, resendCall } from "#lib/server/email.ts";
import { SITE_URL } from "#lib/contact.ts";
import type { CampaignAnswer } from "#lib/campaign.ts";

/**
 * Envoi de campagnes email via Resend (https://resend.com).
 * Variables d'environnement serveur : RESEND_API_KEY et CAMPAIGN_FROM
 * (ex. « Mezzaterra <bonjour@mezzaterra.be> », domaine vérifié chez Resend).
 * Sans ces variables, l'admin retombe sur « copier les adresses / ouvrir ma messagerie ».
 */

type Attachment = { filename: string; content: string };

const MAX_RECIPIENTS = 500;
const BATCH_SIZE = 100;

function enabled(): boolean {
  return Boolean(RESEND_API_KEY && CAMPAIGN_FROM);
}

/** Texte brut → HTML sobre aux couleurs Mezzaterra (liens cliquables, paragraphes). */
function renderHtml(text: string, origin: string, unsubscribeUrl: string, hasImage: boolean): string {
  const paragraphs = escapeHtml(text)
    .split(/\n{2,}/)
    .map((p) =>
      p
        .replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="color:${C.teal}">$1</a>`)
        .replace(/\n/g, "<br>"),
    )
    .map((p) => `<p style="margin:0 0 16px;line-height:1.6">${p}</p>`)
    .join("");

  return emailLayout(
    `<img src="${origin}/logo-simplified.png" alt="Mezzaterra" width="160" style="display:block;margin:0 auto 20px">
${paragraphs}
${hasImage ? `<p style="margin:0 0 16px;color:${C.muted};font-size:14px">Le visuel de la soirée est en pièce jointe.</p>` : ""}`,
    {
      padding: "32px 28px",
      footer: `<p style="font-size:12px;color:${C.muted};margin:16px 0 0">Mezzaterra — vins des Abruzzes · <a href="${unsubscribeUrl}" style="color:${C.muted}">Se désinscrire</a></p>`,
    },
  );
}

/**
 * Clé d'idempotence d'un envoi (Resend ignore un second envoi de même clé pendant 24 h), tirée du
 * message et des adresses demandées, pas du contenu exact : relancer un lot dont la réponse s'est
 * perdue garde la même clé même si quelqu'un s'est désinscrit entre-temps.
 */
function idempotencyKey(...parts: unknown[]): string {
  return `campaign-${createHash("sha256").update(JSON.stringify(parts)).digest("hex")}`;
}

/** Ce que devient un envoi : parti, refusé (rien n'est parti), contenu refusé, ou peut-être parti. */
type Outcome = { status: "sent" } | { status: "refused" | "invalid" | "uncertain"; reason: string };

/**
 * `retry` : cet envoi a déjà été tenté sans réponse. Un refus qui ne tient pas à son contenu (quota,
 * clé) ne dit alors rien du premier essai : il reste incertain.
 */
async function sendOnce(path: "/emails" | "/emails/batch", payload: unknown, key: string, retry: boolean): Promise<Outcome> {
  let { status, body } = await resendCall(path, payload, key);
  /* Trop d'appels par seconde : rien n'est parti, on attend son tour. */
  for (let i = 0; i < 3 && status === 429 && body.includes("rate_limit_exceeded"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ({ status, body } = await resendCall(path, payload, key));
  }
  if (status !== null && status >= 200 && status < 300) return { status: "sent" };
  /* Même clé, autre contenu : le lot est déjà parti, avant une désinscription. */
  if (status === 409 && body.includes("invalid_idempotent_request")) return { status: "sent" };
  const reason = failureReason(status, body);
  if (status === 400 || status === 422) return { status: "invalid", reason };
  const refused = status !== null && status >= 400 && status < 500 && status !== 408 && status !== 409;
  return { status: refused && !retry ? "refused" : "uncertain", reason };
}

/** Motif affiché dans la gestion. */
function failureReason(status: number | null, body: string): string {
  if (status === null) return "Resend n’a pas répondu";
  if (status >= 500) return `Resend est momentanément en panne (${status})`;
  if (body.includes("daily_quota_exceeded")) return "quota d’emails du jour atteint chez Resend";
  if (body.includes("monthly_quota_exceeded")) return "quota d’emails du mois atteint chez Resend";
  let message = body.slice(0, 200);
  try {
    message = JSON.parse(body).message || message;
  } catch {
    /* Corps qui n'est pas du JSON (page d'erreur) : tel quel. */
  }
  return `refusé par Resend, « ${message || status} »`;
}

/** Client Supabase de l'admin qui appelle (son jeton) ; lève 401/403 s'il n'est pas admin. */
async function adminClient(request: Request) {
  const auth = request.headers.get("authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) throw error(401, "Non authentifié");
  const url = PUBLIC_SUPABASE_URL;
  const key = PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw error(500, "Configuration Supabase manquante");
  const client = createClient<Database>(url, key, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data, error: rpcError } = await client.rpc("is_admin");
  if (rpcError || data !== true) throw error(403, "Accès réservé aux administrateurs");
  return client;
}

export const GET: RequestHandler = async () => Response.json({ enabled: enabled() });

export const POST: RequestHandler = async ({ request, url }) => {
  if (!enabled()) throw error(503, "Envoi d'emails non configuré (RESEND_API_KEY / CAMPAIGN_FROM)");
  const client = await adminClient(request);

  const body = (await request.json().catch(() => null)) as {
    subject?: string;
    text?: string;
    emails?: string[];
    /** Relance d'un lot resté sans réponse : ses adresses au premier essai, qui font sa clé. */
    lot?: string[];
    /** Un email par appel à Resend, au lieu d'un lot : toujours le cas avec une pièce jointe. */
    unit?: boolean;
    /** Ancien format (page chargée avant le déploiement) : `[{ email }]`. */
    recipients?: { email?: string }[];
    attachment?: Attachment | null;
  } | null;

  const subject = body?.subject?.trim();
  const text = body?.text?.trim();
  const emails = [
    ...new Set(
      (body?.emails ?? body?.recipients?.map((r) => r?.email) ?? [])
        .map((e) => String(e ?? "").trim().toLowerCase())
        .filter(isValidEmail),
    ),
  ];
  if (!subject || !text) throw error(400, "Objet et message obligatoires");
  if (!emails.length) throw error(400, "Aucun destinataire valide");
  /* Avant l'appel qui crée une ligne par adresse : un envoi refusé n'écrit rien. */
  if (emails.length > MAX_RECIPIENTS) throw error(400, `Maximum ${MAX_RECIPIENTS} destinataires par envoi`);

  const retry = Array.isArray(body?.lot);
  if (retry && emails.length > BATCH_SIZE) throw error(400, `Maximum ${BATCH_SIZE} destinataires par relance`);

  /* Jeton de désinscription de chaque adresse ; les désinscrits ne reviennent pas, quelle que soit l'audience. */
  const { data, error: recipientsError } = await client.rpc("campaign_recipients", { p_emails: emails });
  if (recipientsError) throw error(500, `Destinataires illisibles : ${recipientsError.message}`);
  const tokens = new Map((data || []).map((r) => [r.recipient_email, r.token]));

  const attachment = body?.attachment?.content
    ? [{ filename: body.attachment.filename || "visuel.png", content: body.attachment.content }]
    : undefined;

  const unit = Boolean(attachment || body?.unit);
  const campaign = [subject, text, Boolean(attachment)];
  const answer: CampaignAnswer = { served: [], refused: [], invalid: [], uncertain: [], unsubscribed: emails.filter((e) => !tokens.has(e)) };

  /* L'API batch de Resend n'accepte pas les pièces jointes : envoi unitaire dans ce cas. */
  const size = unit ? 1 : BATCH_SIZE;
  for (let i = 0; i < emails.length; i += size) {
    const asked = emails.slice(i, i + size);
    const chunk = asked.filter((e) => tokens.has(e));
    if (!chunk.length) continue;
    const payload = chunk.map((email) => {
      const unsubscribeUrl = `${SITE_URL}/desinscription?t=${tokens.get(email)}`;
      return {
        from: CAMPAIGN_FROM,
        to: [email],
        subject,
        text: `${text}\n\n—\nSe désinscrire : ${unsubscribeUrl}`,
        html: renderHtml(text, url.origin, unsubscribeUrl, Boolean(attachment)),
        headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
        ...(attachment ? { attachments: attachment } : {}),
      };
    });

    /* Un échec (même réseau) est rapporté sans interrompre la campagne : une réponse 500 après des
       emails déjà partis pousserait à relancer l'envoi, donc à envoyer des doublons. */
    const outcome = unit
      ? await sendOnce("/emails", payload[0], idempotencyKey(campaign, chunk[0]), retry)
      : await sendOnce("/emails/batch", payload, idempotencyKey(campaign, body?.lot ?? asked), retry);
    if (outcome.status === "sent") answer.served.push(...chunk);
    else answer[outcome.status].push({ emails: chunk, reason: outcome.reason });
  }

  /* Totaux : seuls lus par une page chargée avant le déploiement. */
  const people = (groups: { emails: string[] }[]) => groups.reduce((n, g) => n + g.emails.length, 0);
  return Response.json({
    ...answer,
    sent: answer.served.length,
    failed: people([...answer.refused, ...answer.invalid, ...answer.uncertain]),
    skipped: answer.unsubscribed.length,
  });
};
