import { createHash } from "node:crypto";
import { error } from "@sveltejs/kit";
import { createClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from "$app/env/public";
import { RESEND_API_KEY, CAMPAIGN_FROM } from "$app/env/private";
import type { RequestHandler } from "./$types";
import type { Database } from "#lib/database.types.ts";
import { EMAIL_COLORS as C, emailLayout, escapeHtml, isValidEmail, resendCall } from "#lib/server/email.ts";
import { SITE_URL } from "#lib/contact.ts";
import { CAMPAIGN_LOT, type CampaignAnswer } from "#lib/campaign.ts";

/**
 * Envoi de campagnes email via Resend (https://resend.com).
 * Variables d'environnement serveur : RESEND_API_KEY et CAMPAIGN_FROM
 * (ex. « Mezzaterra <bonjour@mezzaterra.be> », domaine vérifié chez Resend).
 * Sans ces variables, l'admin retombe sur « copier les adresses / ouvrir ma messagerie ».
 */

type Attachment = { filename: string; content: string };

/** Panne avant le premier envoi : un code 4xx, que la page lit comme « rien n'est parti » (au-delà, peut-être). */
const NOTHING_SENT = 424;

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
 * Clé d'idempotence d'un email (Resend ignore un second envoi de même clé pendant 24 h) : le message et
 * l'adresse, pas le contenu exact ni les autres destinataires. Relancer une campagne, d'ici ou d'un
 * autre appareil, avec une audience différente ou non, ne la renvoie donc pas à qui l'a reçue.
 */
function idempotencyKey(...parts: unknown[]): string {
  return `campaign-${createHash("sha256").update(JSON.stringify(parts)).digest("hex")}`;
}

/** Envoie un email et dit ce qu'il devient (voir CampaignAnswer). */
async function sendOne(
  payload: unknown,
  key: string,
): Promise<{ status: "served" } | { status: "invalid" | "refused" | "uncertain"; reason: string }> {
  let { ok, status, body } = await resendCall("/emails", payload, key);
  /* Trop d'appels par seconde : rien n'est parti, on attend son tour. */
  for (let i = 0; i < 3 && status === 429 && body.includes("rate_limit_exceeded"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ({ ok, status, body } = await resendCall("/emails", payload, key));
  }
  /* Même clé, contenu un peu différent (visuel redessiné sur un autre appareil) : déjà parti. */
  if (ok || (status === 409 && body.includes("invalid_idempotent_request"))) return { status: "served" };
  const reason = failureReason(status, body);
  if (status === 400 || status === 422) return { status: "invalid", reason };
  /* Sans réponse, en panne ou déjà en cours ailleurs (409) : peut-être parti. */
  return { status: [401, 403, 404, 429].includes(status) ? "refused" : "uncertain", reason };
}

/** Motif affiché dans la gestion. */
function failureReason(status: number, body: string): string {
  if (status === 0) return "Resend n’a pas répondu";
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
  if (!url || !key) throw error(NOTHING_SENT, "Configuration Supabase manquante");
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
  if (!enabled()) throw error(NOTHING_SENT, "Envoi d'emails non configuré (RESEND_API_KEY / CAMPAIGN_FROM)");
  const client = await adminClient(request);

  const body = (await request.json().catch(() => null)) as {
    subject?: string;
    text?: string;
    /** Au plus CAMPAIGN_LOT adresses par appel (découpage : `sendCampaign`). */
    to?: string[];
    attachment?: Attachment | null;
    /** Ce que montre le visuel joint (date, heure, prix) : le corriger en fait un autre message. */
    flyer?: string;
  } | null;

  const subject = body?.subject?.trim();
  const text = body?.text?.trim();
  /* Page ouverte avant une mise à jour : elle parle l'ancien format. */
  if (!Array.isArray(body?.to) || body.to.length > CAMPAIGN_LOT) throw error(400, "Rechargez la page avant d’envoyer.");
  const emails = [...new Set(body.to.map((e) => String(e ?? "").trim().toLowerCase()).filter(isValidEmail))];
  if (!subject || !text) throw error(400, "Objet et message obligatoires");
  if (!emails.length) throw error(400, "Aucun destinataire valide");
  /* Jeton de désinscription de chaque adresse ; les désinscrits ne reviennent pas, quelle que soit l'audience. */
  const { data, error: recipientsError } = await client.rpc("campaign_recipients", { p_emails: emails });
  if (recipientsError) throw error(NOTHING_SENT, `Destinataires illisibles : ${recipientsError.message}`);
  const tokens = new Map((data || []).map((r) => [r.recipient_email, r.token]));

  const attachment = body?.attachment?.content
    ? [{ filename: body.attachment.filename || "visuel.png", content: body.attachment.content }]
    : undefined;

  const answer: CampaignAnswer = { served: [], invalid: [], refused: [], uncertain: [], unsubscribed: emails.filter((e) => !tokens.has(e)), stopped: false };

  /* Un échec (même réseau) est rapporté sans interrompre l'envoi : une réponse 500 après des emails déjà
     partis laisserait croire qu'aucun ne l'est. */
  let unanswered = 0;
  for (const [email, token] of tokens) {
    const unsubscribeUrl = `${SITE_URL}/desinscription?t=${token}`;
    const outcome = await sendOne(
      {
        from: CAMPAIGN_FROM,
        to: [email],
        subject,
        text: `${text}\n\n—\nSe désinscrire : ${unsubscribeUrl}`,
        html: renderHtml(text, url.origin, unsubscribeUrl, Boolean(attachment)),
        headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
        ...(attachment ? { attachments: attachment } : {}),
      },
      idempotencyKey(subject, text, body.flyer ?? "", email),
    );
    if (outcome.status === "served") answer.served.push(email);
    else answer[outcome.status].push({ emails: [email], reason: outcome.reason });
    /* Quota, clé refusée, Resend en panne : les suivants échoueraient aussi. Pas tentés, ils restent à
       envoyer, au lieu de passer tous pour « peut-être servis ». */
    unanswered = outcome.status === "uncertain" ? unanswered + 1 : 0;
    if (outcome.status === "refused" || unanswered === 2) {
      answer.stopped = true;
      break;
    }
  }

  return Response.json(answer);
};
