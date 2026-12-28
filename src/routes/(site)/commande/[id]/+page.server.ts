import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { isUuid } from "#lib/publicData.ts";
import { toNumber } from "#lib/format.ts";

/**
 * Confirmation d'une commande en ligne (/commande/<web_order.id>, identifiant aléatoire) : retour de
 * Stripe après paiement (le webhook peut arriver quelques secondes après le client : « open » = en
 * cours), ou commande à payer à la réception (« placed »).
 */
export const load: PageServerLoad = async ({ params }) => {
  if (!isUuid(params.id)) error(404, "Commande introuvable");
  const db = supabaseAdmin();
  if (!db) error(503, "Commande indisponible pour le moment");
  const { data } = await db
    .from("web_order")
    .select("status, fulfilment, total, first_name, zip_code, city")
    .eq("id", params.id)
    .maybeSingle();
  if (!data) error(404, "Commande introuvable");
  return { order: { ...data, total: toNumber(data.total) } };
};
