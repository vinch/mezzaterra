import { redirect } from "@sveltejs/kit";
import { orderPath, releaseWebOrder } from "#lib/server/shop.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { isUuid } from "#lib/publicData.ts";
import type { PageServerLoad } from "./$types";

/**
 * Retour de Stripe sans payer (cancel_url `?annule=<commande>`) : la commande est abandonnée. Le retour
 * arrière du navigateur, lui, ne passe pas par cette adresse : la page le fait elle-même (DELETE /api/order).
 */
export const load: PageServerLoad = async ({ url }) => {
  const id = url.searchParams.get("annule");
  if (id === null) return;
  const db = supabaseAdmin();
  const { standing } = isUuid(id) && db ? await releaseWebOrder(db, { id }) : { standing: null };
  redirect(303, standing ? orderPath(standing) : "/panier");
};
