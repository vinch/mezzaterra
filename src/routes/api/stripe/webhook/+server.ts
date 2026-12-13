import { error, json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import type Stripe from "stripe";
import type { RequestHandler } from "./$types";
import { stripe } from "$lib/server/stripe";
import { supabaseAdmin } from "$lib/server/supabaseAdmin";
import { EMAIL_COLORS as C, contactFrom, contactTo, emailEyebrow, emailLayout, escapeHtml, resendPost } from "$lib/server/email";
import { customerDisplayLabel } from "$lib/customerDisplay";
import { formatEUR } from "$lib/format";

/**
 * Webhook Stripe (checkout.session.completed, checkout.session.async_payment_succeeded) : paiement
 * enregistré par record_stripe_payment, puis alerte à CONTACT_TO. Une erreur renvoie 500 : Stripe
 * réessaie. Flux complet et variables : README, migration 20261213120000.
 */

/** Résultats de record_stripe_payment qui donnent lieu à une alerte (« duplicate » : webhook rejoué). */
const OUTCOME_NOTES = {
  paid: "La vente est passée à « Payée » : stock sorti et facture numérotée.",
  amount_mismatch:
    "Le montant payé ne correspond plus au total de la vente (modifiée après l’ouverture du paiement). Statut inchangé : à régler à la main.",
  already_settled: "La vente était déjà réglée ou annulée : ce paiement est probablement à rembourser depuis Stripe.",
};
type NotifiedOutcome = keyof typeof OUTCOME_NOTES;

function paymentReference(session: Stripe.Checkout.Session): string {
  const intent = session.payment_intent;
  return (typeof intent === "string" ? intent : intent?.id) ?? session.id;
}

async function notify(customer: string, amountCents: number, outcome: NotifiedOutcome, reference: string) {
  const from = contactFrom();
  if (!env.RESEND_API_KEY || !from) return;
  const amount = formatEUR(amountCents / 100);
  const note = OUTCOME_NOTES[outcome];
  const failure = await resendPost(
    "/emails",
    {
      from,
      to: [contactTo()],
      subject: `${outcome === "paid" ? "[Paiement]" : "[Paiement à vérifier]"} ${amount} — ${customer}`,
      text: `Paiement en ligne reçu : ${amount} — ${customer}.\n\n${note}\n\nRéférence Stripe : ${reference}`,
      html: emailLayout(`${emailEyebrow("Paiement en ligne")}
<p style="margin:0 0 12px;font-size:18px"><strong>${escapeHtml(amount)}</strong> — ${escapeHtml(customer)}</p>
<p style="margin:0 0 12px;line-height:1.6;font-size:15px">${escapeHtml(note)}</p>
<p style="margin:0;font-size:13px;color:${C.muted}">Référence Stripe : ${escapeHtml(reference)}</p>`),
    },
    `payment-${reference}`,
  );
  if (failure) console.error(`Alerte de paiement non envoyée : ${failure}`);
}

export const POST: RequestHandler = async ({ request }) => {
  const client = stripe();
  const secret = env.STRIPE_WEBHOOK_SECRET;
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

  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
    return json({ received: true });
  }
  const session = event.data.object;
  const saleId = session.metadata?.sale_id;
  /* Paiement d'autre chose sur le même compte Stripe, ou pas encore acquis : rien à enregistrer ici. */
  if (!saleId || session.payment_status !== "paid" || !session.amount_total) return json({ received: true });

  const reference = paymentReference(session);
  /* Nom du client lu en parallèle : il ne sert qu'à l'alerte. */
  const [{ data, error: e }, { data: sale }] = await Promise.all([
    db.rpc("record_stripe_payment", { p_sale_id: saleId, p_amount_cents: session.amount_total, p_reference: reference }),
    db.from("sale").select("customer ( first_name, last_name, company_name )").eq("id", saleId).maybeSingle(),
  ]);
  if (e) {
    console.error(`Paiement Stripe ${reference} non enregistré (vente ${saleId}) :`, e.message);
    error(500, "Paiement non enregistré");
  }
  const outcome = data as NotifiedOutcome | "duplicate";
  if (outcome !== "duplicate") {
    const customer = sale?.customer ? customerDisplayLabel(sale.customer) : "Client inconnu";
    await notify(customer, session.amount_total, outcome, reference);
  }
  return json({ received: true });
};
