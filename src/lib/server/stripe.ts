import Stripe from "stripe";
import { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_ALLOW_TEST_EVENTS, SUPABASE_SERVICE_ROLE_KEY } from "$app/env/private";

/**
 * Client Stripe du serveur (STRIPE_SECRET_KEY : clé de test sur les previews, clé live en production).
 * null si la clé n'est pas configurée : le paiement en ligne est alors simplement indisponible.
 */
let client: Stripe | null | undefined;

/**
 * Réglages communs des sessions Checkout : paiements confirmés sur le moment (Apple Pay et Google Pay
 * passent par « card »), pas de SEPA différé qui laisserait une vente en suspens.
 */
export const CHECKOUT_BASE = {
  mode: "payment",
  allowed_payment_method_types: ["card", "bancontact"],
  locale: "fr",
} satisfies Stripe.Checkout.SessionCreateParams;

export function stripe(): Stripe | null {
  if (client === undefined) client = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;
  return client;
}

/**
 * Pourquoi aucun paiement en ligne ne peut être pris (texte pour la gestion) ; null : tout est prêt. Il
 * faut de quoi encaisser et de quoi l'enregistrer : sans le secret du webhook, le client paierait et la
 * vente resterait impayée. Une clé de test ne sert que sur une base de test (STRIPE_ALLOW_TEST_EVENTS=true) :
 * ailleurs, le webhook ignore le paiement et son expiration.
 */
export function paymentBlocker(): string | null {
  if (!STRIPE_SECRET_KEY) return "Stripe n’est pas encore branché : sa clé manque sur le serveur (STRIPE_SECRET_KEY).";
  if (!STRIPE_WEBHOOK_SECRET || !SUPABASE_SERVICE_ROLE_KEY) {
    const missing = STRIPE_WEBHOOK_SECRET ? "SUPABASE_SERVICE_ROLE_KEY" : "STRIPE_WEBHOOK_SECRET";
    return `Stripe n’est branché qu’à moitié : les clients paieraient sans que la vente soit enregistrée (il manque ${missing} sur le serveur).`;
  }
  if (/^(sk|rk)_test_/.test(STRIPE_SECRET_KEY) && STRIPE_ALLOW_TEST_EVENTS !== "true") {
    return "Stripe est branché avec une clé de test : les paiements ne seraient pas enregistrés.";
  }
  return null;
}

/** Client Stripe pour faire payer ; null tant que `paymentBlocker` a une raison de refuser. */
export function paymentClient(): Stripe | null {
  return paymentBlocker() ? null : stripe();
}

/**
 * Ferme une session Checkout pour qu'elle ne puisse plus être payée. Stripe refuse de fermer une session
 * payée : « complete », elle suit son cours (webhook). « unknown » : Stripe injoignable, la session est
 * peut-être encore ouverte.
 */
export async function closeSession(client: Stripe, id: string): Promise<"closed" | "complete" | "unknown"> {
  try {
    await client.checkout.sessions.expire(id);
    return "closed";
  } catch {
    const session = await client.checkout.sessions.retrieve(id).catch(() => null);
    return session?.status === "complete" ? "complete" : session?.status === "expired" ? "closed" : "unknown";
  }
}

/** Sessions relues avant d'en ouvrir une autre : bien plus que leur durée, pour voir un paiement dont le webhook tarde. */
const RECENT_SESSIONS_S = 24 * 60 * 60;

/**
 * Ferme les sessions encore ouvertes d'une vente (lien de paiement ouvert deux fois) : une seule reste
 * payable à la fois. « complete » : l'une d'elles est déjà payée, il ne faut pas en ouvrir d'autre.
 */
export async function closeSaleSessions(client: Stripe, saleId: string): Promise<"closed" | "complete" | "unknown"> {
  try {
    const created = { gte: Math.floor(Date.now() / 1000) - RECENT_SESSIONS_S };
    const open: string[] = [];
    for await (const s of client.checkout.sessions.list({ created, limit: 100 })) {
      if (s.metadata?.sale_id !== saleId) continue;
      if (s.status === "complete") return "complete";
      if (s.status === "open") open.push(s.id);
    }
    for (const id of open) {
      const result = await closeSession(client, id);
      if (result !== "closed") return result;
    }
    return "closed";
  } catch (e) {
    console.error("Sessions Stripe de la vente non relues :", e);
    return "unknown";
  }
}
