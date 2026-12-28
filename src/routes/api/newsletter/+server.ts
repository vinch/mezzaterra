import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { cleanText, isValidEmail } from "#lib/contact.ts";
import { supabase } from "#lib/supabase.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { verifyTurnstile } from "#lib/server/turnstile.ts";

/**
 * Inscription de l'accueil (email_subscriber, source « homepage »), après la vérification anti-robot.
 * Répond `status` : « subscribed » ou « already_subscribed ».
 * Sans SUPABASE_SERVICE_ROLE_KEY, la clé publique sert encore : elle suffit tant que la migration
 * 20261228160000, qui réserve la table au serveur, n'est pas appliquée.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) error(400, "Requête invalide");

  const email = cleanText(body.email).toLowerCase();
  if (!isValidEmail(email)) error(400, "Cette adresse email ne semble pas valide.");
  if (!(await verifyTurnstile(cleanText(body.turnstileToken, 4096), getClientAddress))) {
    error(403, "La vérification anti-robot a échoué. Merci de réessayer.");
  }

  const { error: e } = await (supabaseAdmin() ?? supabase).from("email_subscriber").insert({ email, source: "homepage" });
  if (e?.code === "23505") return Response.json({ status: "already_subscribed" });
  if (e) {
    console.error("Abonné non enregistré :", e.message);
    error(503, "Impossible d’enregistrer l’email pour le moment.");
  }
  return Response.json({ status: "subscribed" });
};
