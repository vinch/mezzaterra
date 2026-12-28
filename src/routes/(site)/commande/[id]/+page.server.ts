import { error } from "@sveltejs/kit";
import { isSettled } from "#lib/sales.ts";
import type { PageServerLoad } from "./$types";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { isUuid } from "#lib/publicData.ts";
import { toNumber } from "#lib/format.ts";

/**
 * Confirmation d'une commande en ligne (/commande/<web_order.id>, identifiant aléatoire) : retour de
 * Stripe après paiement (le webhook peut arriver quelques secondes après le client : « open » = en
 * cours), ou commande à payer à la réception (« placed »). Rouverte plus tard, elle suit sa vente : réglée,
 * remise au client, ou annulée (vente supprimée).
 */
export const load: PageServerLoad = async ({ params }) => {
  if (!isUuid(params.id)) error(404, "Commande introuvable");
  const db = supabaseAdmin();
  if (!db) error(503, "Commande indisponible pour le moment");
  const { data } = await db
    .from("web_order")
    .select("status, fulfilment, total, first_name, zip_code, city, sale ( status, invoice_number )")
    .eq("id", params.id)
    .maybeSingle();
  if (!data) error(404, "Commande introuvable");
  const { sale, status, ...order } = data;
  const cancelled = sale?.status === "cancelled" || (status === "placed" && !sale);
  const settled = status === "paid" || (!!sale && isSettled(sale));
  return {
    order: {
      ...order,
      id: params.id,
      total: toNumber(data.total),
      state: cancelled ? "cancelled" : status === "expired" ? "expired" : settled ? "paid" : status === "placed" ? "to_pay" : "confirming",
      /* « Clôturée » ne dit pas si les bouteilles sont remises (facture imprimée avant la livraison). */
      handover: sale?.status === "delivered" ? "done" : sale?.status === "closed" ? "unknown" : "to_arrange",
      online: status !== "placed",
    },
  };
};
