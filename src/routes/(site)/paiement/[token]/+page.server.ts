import { error, fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { supabaseAdmin } from "$lib/server/supabaseAdmin";
import { stripe } from "$lib/server/stripe";
import { isValidEmail } from "$lib/server/email";
import { isUuid } from "$lib/publicData";
import { SALE_LINE_ITEMS_SELECT, globalDiscountAmount, isPayableOnline, saleItemDescription } from "$lib/sales";
import { formatDate, toNumber } from "$lib/format";
import { lineTotal } from "$lib/analytics";

/**
 * Lien de paiement d'une vente (/paiement/<sale.payment_token>). La vente est lue avec la clé
 * service_role : seul le jeton (aléatoire) ouvre cette page. Flux complet : README, migration 20261213120000.
 */

/** Durée de validité d'une session de paiement (au moins 30 minutes chez Stripe). */
const SESSION_TTL_S = 60 * 60;

/* Paiements déjà reçus : après un montant qui ne correspondait plus, la vente reste à régler à la main
   (pas de second paiement en ligne). */
const SALE_COLUMNS = "id, date, status, invoice_number, total_price, payment ( amount )";

async function loadSale<S extends string>(token: string, select: S) {
  if (!isUuid(token)) error(404, "Ce lien de paiement n’existe pas.");
  const db = supabaseAdmin();
  if (!db) error(503, "Le paiement en ligne n’est pas disponible pour le moment.");
  const { data, error: e } = await db.from("sale").select(select).eq("payment_token", token).maybeSingle();
  if (e) {
    console.error("Lien de paiement : vente non lue :", e.message);
    error(503, "Le paiement en ligne n’est pas disponible pour le moment.");
  }
  if (!data) error(404, "Ce lien de paiement n’existe pas.");
  return data;
}

export const load: PageServerLoad = async ({ params }) => {
  const sale = await loadSale(params.token, `${SALE_COLUMNS}, customer ( first_name ), sale_item ( ${SALE_LINE_ITEMS_SELECT} )`);
  const items = sale.sale_item ?? [];
  return {
    firstName: sale.customer?.first_name ?? "",
    date: formatDate(sale.date),
    status: sale.status,
    /* La facture n'est numérotée qu'au paiement : une vente qui en a une est réglée. */
    paid: !!sale.invoice_number || sale.status === "paid" || sale.status === "closed",
    payable: isPayableOnline(sale) && !sale.payment.length,
    received: sale.payment.reduce((n, p) => n + toNumber(p.amount), 0),
    total: toNumber(sale.total_price),
    globalDiscount: globalDiscountAmount(items, sale.total_price),
    lines: items.map((item) => ({ label: saleItemDescription(item), quantity: item.quantity, total: lineTotal(item) })),
  };
};

export const actions: Actions = {
  default: async ({ params, url }) => {
    const client = stripe();
    if (!client) return fail(503, { message: "Le paiement en ligne n’est pas encore disponible. Contactez-nous pour régler autrement." });

    /* Relu au moment de payer : statut et montant du moment, jamais ceux de la page affichée. */
    const sale = await loadSale(params.token, `${SALE_COLUMNS}, customer ( email )`);
    if (!isPayableOnline(sale) || sale.payment.length) return fail(409, { message: "Cette commande n’est plus à payer en ligne." });
    const cents = Math.round(toNumber(sale.total_price) * 100);

    const back = `${url.origin}/paiement/${params.token}`;
    const email = sale.customer?.email?.trim();
    const label = `Commande Mezzaterra du ${formatDate(sale.date)}`;
    const session = await client.checkout.sessions
      .create({
        mode: "payment",
        /* Paiements confirmés sur le moment (Apple Pay et Google Pay passent par « card ») : pas de SEPA différé. */
        allowed_payment_method_types: ["card", "bancontact"],
        locale: "fr",
        line_items: [{ quantity: 1, price_data: { currency: "eur", unit_amount: cents, product_data: { name: label } } }],
        customer_email: email && isValidEmail(email) ? email : undefined,
        metadata: { sale_id: sale.id },
        /* Aussi sur le paiement, pour retrouver la vente depuis le tableau de bord Stripe (remboursement). */
        payment_intent_data: { metadata: { sale_id: sale.id }, description: label },
        expires_at: Math.floor(Date.now() / 1000) + SESSION_TTL_S,
        success_url: `${back}?retour=ok`,
        cancel_url: back,
      })
      .catch((e) => {
        console.error("Session Stripe non créée :", e);
        return null;
      });
    if (!session?.url) return fail(502, { message: "Le paiement n’a pas pu démarrer. Merci de réessayer dans un instant." });
    redirect(303, session.url);
  },
};
