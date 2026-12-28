import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { cleanText, isValidEmail } from "#lib/contact.ts";
import { isUuid } from "#lib/publicData.ts";
import { supabase } from "#lib/supabase.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { verifyTurnstile } from "#lib/server/turnstile.ts";

/**
 * Réservation d'une dégustation (fonction SQL register_for_tasting), après la vérification anti-robot.
 * Répond `status` : « confirmed », « waitlist » (aussi pour qui attend déjà) ou « already_registered ».
 * Sans SUPABASE_SERVICE_ROLE_KEY, la clé publique sert encore : elle suffit tant que la migration
 * 20261228135500, qui réserve la fonction au serveur, n'est pas appliquée.
 */

/** Refus de register_for_tasting, dits au visiteur. */
const REFUSALS: Record<string, string> = {
  invalid_email: "Cette adresse email ne semble pas valide.",
  invalid_name: "Merci d’indiquer votre prénom.",
  invalid_seats: "Le nombre de places doit être compris entre 1 et 10.",
  past: "Cette dégustation est déjà passée.",
  not_found: "Cette dégustation n’existe plus.",
};

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) error(400, "Requête invalide");

  const tastingId = cleanText(body.tastingId);
  const firstName = cleanText(body.firstName, 80);
  const email = cleanText(body.email).toLowerCase();
  const seats = Number(body.seats);
  if (!isUuid(tastingId)) error(400, REFUSALS.not_found);
  if (!firstName) error(400, REFUSALS.invalid_name);
  if (!isValidEmail(email)) error(400, REFUSALS.invalid_email);
  if (!Number.isInteger(seats)) error(400, REFUSALS.invalid_seats);

  if (!(await verifyTurnstile(cleanText(body.turnstileToken, 4096), getClientAddress))) {
    error(403, "La vérification anti-robot a échoué. Merci de réessayer.");
  }

  const { data: status, error: e } = await (supabaseAdmin() ?? supabase).rpc("register_for_tasting", {
    p_tasting_id: tastingId,
    p_first_name: firstName,
    p_last_name: cleanText(body.lastName, 80),
    p_email: email,
    p_phone: cleanText(body.phone, 40),
    p_seats: seats,
  });
  if (e) {
    const refusal = REFUSALS[e.message];
    if (refusal) error(409, refusal);
    console.error("Réservation non enregistrée :", e.message);
    error(503, "Impossible d’enregistrer votre inscription pour le moment.");
  }
  return Response.json({ status });
};
