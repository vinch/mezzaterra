import Stripe from "stripe";
import { STRIPE_SECRET_KEY, STRIPE_ALLOW_TEST_EVENTS } from "$app/env/private";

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
 * Paiements de test acceptés ici : clé live, ou STRIPE_ALLOW_TEST_EVENTS=true (base de test). Avec une
 * clé de test sur la base de production, le webhook ignorerait le paiement et son expiration.
 */
export function stripeUsable(): boolean {
  return !/^(sk|rk)_test_/.test(STRIPE_SECRET_KEY ?? "") || STRIPE_ALLOW_TEST_EVENTS === "true";
}
