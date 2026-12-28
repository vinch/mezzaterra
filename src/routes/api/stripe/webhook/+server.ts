import { error } from "@sveltejs/kit";
import { STRIPE_WEBHOOK_SECRET, STRIPE_ALLOW_TEST_EVENTS } from "$app/env/private";
import type Stripe from "stripe";
import type { RequestHandler } from "./$types";
import { stripe } from "#lib/server/stripe.ts";
import { supabaseAdmin } from "#lib/server/supabaseAdmin.ts";
import { sendAlert } from "#lib/server/email.ts";
import { customerDisplayLabel } from "#lib/customerDisplay.ts";
import { webOrderAlert, type AlertContext } from "#lib/server/shop.ts";
import { formatEUR } from "#lib/format.ts";

/**
 * Webhook Stripe : checkout.session.completed et async_payment_succeeded enregistrent le paiement
 * d'une vente (lien de paiement, record_stripe_payment) ou d'une commande de la boutique
 * (complete_web_order), puis alertent CONTACT_TO ; checkout.session.expired libère le stock réservé
 * par une commande abandonnée. Une erreur renvoie 500 : Stripe réessaie. Les événements de test sont
 * ignorés sauf STRIPE_ALLOW_TEST_EVENTS=true : la base est celle de la production, un paiement fictif
 * y sortirait du stock et une facture. Flux complet : README, migrations 20261213120000 et 20261214120000.
 */

/** Résultats de record_stripe_payment (lien de paiement d'une vente), avec le texte de leur alerte. */
const SALE_NOTES: Record<string, string> = {
  paid: "La vente est passée à « Payée » : stock sorti et facture numérotée.",
  amount_mismatch:
    "Le montant payé ne correspond plus au total de la vente (modifiée après l’ouverture du paiement). Statut inchangé : à régler à la main.",
  already_settled: "La vente était déjà réglée ou annulée : ce paiement est probablement à rembourser depuis Stripe.",
  sale_missing: "La vente a été supprimée pendant le paiement : rien n’a été enregistré, ce paiement est à rembourser depuis Stripe.",
};
/** Résultats de complete_web_order (commande de la boutique). */
const ORDER_NOTES: Record<string, string> = {
  paid: "Vente créée et passée à « Payée » : stock sorti et facture numérotée.",
  amount_mismatch: "Le montant payé ne correspond pas au total de la commande : vente créée « En attente », à régler à la main.",
  stock_short: "Le stock ne suffit plus pour cette commande (vendu entre-temps) : vente créée « En attente », à régler avec le client.",
  already_settled: "Cette commande était déjà payée : ce paiement en double est à rembourser depuis Stripe.",
  order_missing: "Commande en ligne introuvable : rien n’a été enregistré, ce paiement est à rembourser depuis Stripe.",
};
type Db = NonNullable<ReturnType<typeof supabaseAdmin>>;

function paymentReference(session: Stripe.Checkout.Session): string {
  const intent = session.payment_intent;
  return (typeof intent === "string" ? intent : intent?.id) ?? session.id;
}

/** Alerte email du paiement : « sent », « disabled » (Resend non configuré) ou « failed ». */
function notify(ctx: AlertContext, note: string, amountCents: number, outcome: string, reference: string) {
  const amount = formatEUR(amountCents / 100);
  return sendAlert({
    subject: `${outcome === "paid" ? `[${ctx.title}]` : "[Paiement à vérifier]"} ${amount} — ${ctx.customer}`,
    title: ctx.title,
    amount,
    customer: ctx.customer,
    lines: [note, ...ctx.details],
    footnote: `Référence Stripe : ${reference}`,
    idempotencyKey: `payment-${reference}`,
  });
}

async function saleContext(db: Db, saleId: string): Promise<AlertContext> {
  const { data } = await db.from("sale").select("customer ( first_name, last_name, company_name )").eq("id", saleId).maybeSingle();
  return { customer: data?.customer ? customerDisplayLabel(data.customer) : "Client inconnu", title: "Paiement en ligne", details: [] };
}

export const POST: RequestHandler = async ({ request }) => {
  const client = stripe();
  const secret = STRIPE_WEBHOOK_SECRET;
  const db = supabaseAdmin();
  if (!client || !secret || !db) error(503, "Paiement en ligne non configuré");

  const signature = request.headers.get("stripe-signature");
  if (!signature) error(400, "Signature manquante");
  let event: Stripe.Event;
  try {
    event = await client.webhooks.constructEventAsync(await request.text(), signature, secret);
  } catch {
    error(400, "Signature invalide");
  }

  if (!event.livemode && STRIPE_ALLOW_TEST_EVENTS !== "true") {
    console.warn(`Événement Stripe de test ${event.id} ignoré (STRIPE_ALLOW_TEST_EVENTS)`);
    return Response.json({ received: true });
  }

  if (event.type === "checkout.session.expired") {
    const orderId = event.data.object.metadata?.web_order_id;
    if (orderId) {
      const { error: e } = await db.rpc("expire_web_order", { p_order_id: orderId });
      if (e) error(500, "Commande non libérée");
    }
    return Response.json({ received: true });
  }
  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
    return Response.json({ received: true });
  }

  const session = event.data.object;
  /* Pas encore acquis : rien à enregistrer ici. */
  if (session.payment_status !== "paid" || !session.amount_total) return Response.json({ received: true });
  const reference = paymentReference(session);
  const args = { p_amount_cents: session.amount_total, p_reference: reference };
  const { web_order_id: orderId, sale_id: saleId } = session.metadata ?? {};
  const target = orderId
    ? { label: `commande ${orderId}`, notes: ORDER_NOTES, record: db.rpc("complete_web_order", { ...args, p_order_id: orderId }), context: webOrderAlert(db, orderId) }
    : saleId
      ? { label: `vente ${saleId}`, notes: SALE_NOTES, record: db.rpc("record_stripe_payment", { ...args, p_sale_id: saleId }), context: saleContext(db, saleId) }
      : null;
  /* Paiement d'autre chose sur le même compte Stripe. */
  if (!target) return Response.json({ received: true });

  /* Contexte de l'alerte lu en parallèle de l'enregistrement. */
  const [{ data, error: e }, ctx] = await Promise.all([target.record, target.context]);
  if (e) {
    console.error(`Paiement Stripe ${reference} non enregistré (${target.label}) :`, e.message);
    error(500, "Paiement non enregistré");
  }
  const { outcome, is_new } = data as { outcome: string; is_new: boolean };
  /* Paiement normal déjà traité : webhook rejoué, rien de plus. Un paiement à régler à la main, lui,
     renvoie son alerte tant qu'elle n'est pas partie (Resend ignore un doublon de même clé). */
  if (outcome === "paid" && !is_new) return Response.json({ received: true });
  const sent = await notify(ctx, target.notes[outcome] ?? `Résultat inattendu : ${outcome}.`, session.amount_total, outcome, reference);
  if (sent === "failed" && outcome !== "paid") error(500, "Alerte de paiement non envoyée");
  if (sent === "disabled" && outcome !== "paid") console.error(`Paiement ${reference} à régler à la main (${outcome}), alerte email non configurée`);
  return Response.json({ received: true });
};
