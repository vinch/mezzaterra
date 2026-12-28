import { error } from "@sveltejs/kit";
import { RESEND_API_KEY, TURNSTILE_SECRET_KEY } from "$app/env/private";
import type { RequestHandler } from "./$types";
import { CONTACT_MIN_FILL_MS, cleanText, contactReason } from "#lib/contact.ts";
import { EMAIL_COLORS as C, contactFrom, contactTo, emailEyebrow, emailLayout, escapeHtml, isValidEmail, resendPost } from "#lib/server/email.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { verifyTurnstile } from "#lib/server/turnstile.ts";

/**
 * Formulaire de contact public → message enregistré (gestion, page Demandes) et email via Resend
 * (https://resend.com). L'un des deux suffit : le message n'est perdu que si les deux échouent.
 * Variables d'environnement serveur :
 *  - SUPABASE_SERVICE_ROLE_KEY : enregistrement dans contact_message (seul le serveur y écrit,
 *    après les pièges à robots et Turnstile) ;
 *  - RESEND_API_KEY et CONTACT_FROM (ou, à défaut, CAMPAIGN_FROM) : expéditeur sur un domaine vérifié ;
 *  - CONTACT_TO (facultatif) : destinataire, gianni@mezzaterra.be par défaut ;
 *  - TURNSTILE_SECRET_KEY (facultatif) : CAPTCHA Cloudflare Turnstile, exigé dès qu'il est défini.
 * Si ni l'enregistrement ni l'email ne passent, le formulaire propose d'ouvrir la messagerie (mailto).
 */

const MAX_MESSAGE = 5000;

function enabled(): boolean {
  return Boolean(RESEND_API_KEY && contactFrom());
}

function renderHtml(rows: [string, string][], message: string): string {
  const table = rows
    .filter(([, v]) => v)
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:${C.muted};white-space:nowrap;vertical-align:top">${k}</td><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  const body = escapeHtml(message).replace(/\n/g, "<br>");
  return emailLayout(`${emailEyebrow("Nouveau message — mezzaterra.be")}
<table role="presentation" cellspacing="0" cellpadding="0" style="font-size:15px;margin-bottom:20px">${table}</table>
<p style="margin:0;line-height:1.6;font-size:15px">${body}</p>
<p style="margin:24px 0 0;font-size:13px;color:${C.muted}">Répondez directement à cet email pour écrire à l'expéditeur.</p>`);
}

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) throw error(400, "Requête invalide");

  /* Pièges à robots : champ invisible rempli ou formulaire envoyé trop vite → on ignore sans le dire.
     Seulement sans Turnstile : un gestionnaire de mots de passe remplit aussi le champ invisible, et
     le message d'un vrai visiteur serait perdu. Avec Turnstile, c'est son jeton qui décide (plus bas). */
  const elapsed = typeof body.elapsed === "number" ? body.elapsed : 0;
  if (!TURNSTILE_SECRET_KEY && (cleanText(body.website) || elapsed < CONTACT_MIN_FILL_MS)) return Response.json({ ok: true });

  const reason = contactReason(cleanText(body.reason)) ?? contactReason("autre")!;
  const firstName = cleanText(body.firstName, 80);
  const lastName = cleanText(body.lastName, 80);
  const email = cleanText(body.email, 200).toLowerCase();
  const phone = cleanText(body.phone, 40);
  const subject = cleanText(body.subject, 200);
  const page = cleanText(body.page, 300);
  const message = cleanText(body.message, MAX_MESSAGE);

  if (!firstName) throw error(400, "Merci d’indiquer votre prénom.");
  if (!isValidEmail(email)) throw error(400, "Cette adresse email ne semble pas valide.");
  if (!message) throw error(400, "Votre message est vide.");

  if (!(await verifyTurnstile(cleanText(body.turnstileToken, 4096), getClientAddress))) {
    throw error(403, "La vérification anti-robot a échoué. Merci de réessayer.");
  }

  /* Enregistrement et email en parallèle : l'un des deux suffit. */
  const db = supabaseAdmin();
  const save: Promise<boolean> = db
    ? Promise.resolve(
        db
          .from("contact_message")
          .insert({
            reason: reason.id,
            subject: subject || null,
            first_name: firstName,
            last_name: lastName || null,
            email,
            phone: phone || null,
            page: page || null,
            message,
          }),
      ).then(
        ({ error: e }) => {
          if (e) console.error("Message de contact non enregistré :", e.message);
          return !e;
        },
        () => false,
      )
    : Promise.resolve(false);

  if (!enabled()) {
    if (await save) return Response.json({ ok: true });
    throw error(503, "Envoi d'emails non configuré (RESEND_API_KEY / CONTACT_FROM)");
  }

  const name = [firstName, lastName].filter(Boolean).join(" ");
  const rows: [string, string][] = [
    ["Raison", reason.label],
    ["À propos de", subject],
    ["Nom", name],
    ["Email", email],
    ["Téléphone", phone],
    ["Depuis", page],
  ];
  const text = `${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `${k} : ${v}`)
    .join("\n")}\n\n${message}`;

  /* Une virgule sépare deux adresses (« Dupont, SPRL <…> ») : les signes réservés sortent du nom. */
  const replyName = name.replace(/[<>()[\]:;@\\,"\s]+/g, " ").trim();
  const send = resendPost("/emails", {
    from: contactFrom(),
    to: [contactTo()],
    reply_to: replyName ? `${replyName} <${email}>` : email,
    subject: `[Contact] ${reason.label}${subject ? ` — ${subject}` : ""} — ${name}`,
    text,
    html: renderHtml(rows, message),
  });
  const [saved, failure] = await Promise.all([save, send]);

  if (failure !== null) {
    if (!saved) throw error(502, "L’envoi a échoué. Merci de réessayer dans un instant.");
    console.error(`Email de contact non envoyé (message enregistré dans Demandes) : ${failure}`);
  }
  return Response.json({ ok: true });
};
