import { redirect } from "@sveltejs/kit";
import { stripe } from "#lib/server/stripe.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { isUuid } from "#lib/publicData.ts";
import type { PageServerLoad } from "./$types";

/**
 * Retour de Stripe sans payer (cancel_url `?annule=<commande>`) : la session Stripe est close et la
 * réservation libérée tout de suite. Sinon le client, qui revient changer son panier, buterait sur son
 * propre stock réservé jusqu'à l'expiration (31 à 40 min).
 */
export const load: PageServerLoad = async ({ url }) => {
  const id = url.searchParams.get("annule");
  if (id === null) return;
  const db = supabaseAdmin();
  const client = stripe();
  if (isUuid(id) && db && client) {
    const { data: order } = await db.from("web_order").select("stripe_session_id").eq("id", id).eq("status", "open").maybeSingle();
    if (order?.stripe_session_id) {
      /* Refusé si la session est déjà payée : la commande suit alors son cours (webhook). */
      const closed = await client.checkout.sessions.expire(order.stripe_session_id).then(
        () => true,
        () => false,
      );
      if (closed) await db.rpc("expire_web_order", { p_order_id: id });
    }
  }
  redirect(303, "/panier");
};
