import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { CHECKOUT_BASE, stripe, stripeUsable } from "$lib/server/stripe";
import { supabaseAdmin } from "$lib/server/supabaseAdmin";
import { cleanText as text, isValidEmail } from "$lib/contact";
import { lotLabels, previewToken, webOrderAlert } from "$lib/server/shop";
import { sendAlert } from "$lib/server/email";
import { formatEUR } from "$lib/format";
import { paidOnReceptionWhen } from "$lib/paymentMethods";
import { verifyTurnstile } from "$lib/server/turnstile";
import { isUuid } from "$lib/publicData";
import { CART_MAX_PER_LOT } from "$lib/cart.svelte";

/**
 * Panier → commande en ligne (create_web_order : prix et stock de la base, réservation), puis selon le
 * réglage de la boutique :
 *  - paiement en ligne : session Stripe Checkout, dont l'URL est renvoyée ; le webhook transforme
 *    ensuite la commande payée en vente ;
 *  - paiement à la réception : create_web_order en a déjà fait une vente « En attente » ; alerte email et
 *    URL de la page de confirmation.
 * Flux complet : README, migrations 20261214120000 et 20261219120000.
 */

/** Session Stripe : 31 min (minimum 30) ; la réservation en base dure un peu plus (40 min). */
const SESSION_TTL_S = 31 * 60;

export const POST: RequestHandler = async ({ request, cookies, url, getClientAddress }) => {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) error(400, "Requête invalide");
  /* Mode vu par le visiteur dans le panier ; create_web_order le refuse s'il ne correspond plus au réglage. */
  const online = body.payment !== "on_delivery";
  const client = online ? stripe() : null;
  const db = supabaseAdmin();
  /* Boutique ouverte (ou aperçu) : vérifié par create_web_order, comme le stock et la zone. */
  /* Clé de test sur la base de production (preview) : la commande réserverait du vrai stock, que le
     webhook (événements de test ignorés) ne libérerait jamais. */
  if (!db || (online && (!client || !stripeUsable()))) error(503, "La commande en ligne n’est pas disponible pour le moment.");

  const items = (Array.isArray(body.items) ? body.items : [])
    .map((i: any) => ({ lot_id: String(i?.lot_id ?? ""), quantity: Number(i?.quantity) }))
    .filter((i) => isUuid(i.lot_id) && Number.isInteger(i.quantity) && i.quantity >= 1 && i.quantity <= CART_MAX_PER_LOT);
  const order = {
    payment: online ? "online" : "on_delivery",
    fulfilment: body.fulfilment === "delivery" ? "delivery" : "pickup",
    first_name: text(body.first_name, 80),
    last_name: text(body.last_name, 80),
    email: text(body.email).toLowerCase(),
    phone: text(body.phone, 40),
    address_line_1: text(body.address_line_1),
    zip_code: text(body.zip_code, 10),
    city: text(body.city, 80),
    note: text(body.note, 500),
  };

  if (!items.length) error(400, "Votre panier est vide.");
  if (!order.first_name || !order.last_name) error(400, "Merci d’indiquer votre prénom et votre nom.");
  if (!isValidEmail(order.email)) error(400, "Cette adresse email ne semble pas valide.");
  if (!order.phone) error(400, "Merci d’indiquer un numéro de téléphone pour convenir du retrait ou de la livraison.");
  if (order.fulfilment === "delivery" && (!order.address_line_1 || !order.zip_code || !order.city)) {
    error(400, "Merci de compléter l’adresse de livraison.");
  }
  if (body.age_ok !== true) error(400, "La vente d’alcool est réservée aux personnes de 16 ans ou plus.");
  if (body.terms_ok !== true) error(400, "Merci d’accepter les conditions de vente.");
  /* Anti-robot : chaque commande réserve du stock (40 min en ligne, jusqu'à suppression de la vente à
     payer à la réception), un script pourrait tout bloquer. */
  if (!(await verifyTurnstile(text(body.turnstileToken, 4096), getClientAddress))) {
    error(403, "La vérification anti-robot a échoué. Merci de réessayer.");
  }

  const { data, error: e } = await db.rpc("create_web_order", { p_order: order, p_items: items, p_preview: previewToken(cookies) });
  if (e) {
    /* Messages de create_web_order (panier, stock, zone) : faits pour le visiteur. */
    const known = e.code === "P0001";
    if (!known) console.error("Commande en ligne non créée :", e.message);
    error(known ? 409 : 503, known ? e.message : "La commande n’a pas pu être créée. Merci de réessayer.");
  }
  const created = data as { id: string; total: number; delivery_fee: number; items: { lot_id: string; quantity: number; price: number }[] };

  if (!client) {
    /* À payer à la réception : la vente existe déjà, il reste à prévenir pour convenir du moment. */
    const when = paidOnReceptionWhen(order.fulfilment);
    const ctx = await webOrderAlert(db, created.id);
    const amount = formatEUR(created.total);
    await sendAlert({
      subject: `[${ctx.title}] ${amount} à payer ${when} — ${ctx.customer}`,
      title: ctx.title,
      amount,
      customer: ctx.customer,
      lines: [`Vente créée « En attente » : à payer ${when}, puis à marquer comme payée.`, ...ctx.details],
      idempotencyKey: `web-order-${created.id}`,
    });
    return json({ url: `/commande/${created.id}` });
  }

  const labels = await lotLabels(db, created.items.map((i) => i.lot_id));
  const line = (name: string, eur: number, quantity: number) => ({
    quantity,
    price_data: { currency: "eur", unit_amount: Math.round(eur * 100), product_data: { name } },
  });
  const lineItems = created.items.map((i) => line(labels.get(i.lot_id) ?? "Mezzaterra", Number(i.price), i.quantity));
  if (Number(created.delivery_fee) > 0) lineItems.push(line("Livraison", Number(created.delivery_fee), 1));

  const session = await client.checkout.sessions
    .create({
      ...CHECKOUT_BASE,
      line_items: lineItems,
      customer_email: order.email,
      metadata: { web_order_id: created.id },
      payment_intent_data: {
        metadata: { web_order_id: created.id },
        description: `Mezzaterra — commande en ligne ${order.first_name} ${order.last_name}`,
        /* Reçu Stripe envoyé au client (mode live). */
        receipt_email: order.email,
      },
      expires_at: Math.floor(Date.now() / 1000) + SESSION_TTL_S,
      success_url: `${url.origin}/commande/${created.id}`,
      /* Retour sans payer : /panier libère la réservation (voir panier/+page.server.ts). */
      cancel_url: `${url.origin}/panier?annule=${created.id}`,
    })
    .catch((err) => {
      console.error("Session Stripe non créée :", err);
      return null;
    });
  if (!session?.url) {
    await db.rpc("expire_web_order", { p_order_id: created.id });
    error(502, "Le paiement n’a pas pu démarrer. Merci de réessayer dans un instant.");
  }
  await db.from("web_order").update({ stripe_session_id: session.id }).eq("id", created.id);
  return json({ url: session.url });
};
