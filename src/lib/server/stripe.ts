import Stripe from "stripe";
import { env } from "$env/dynamic/private";

/**
 * Client Stripe du serveur (STRIPE_SECRET_KEY : clé de test sur les previews, clé live en production).
 * null si la clé n'est pas configurée : le paiement en ligne est alors simplement indisponible.
 */
let client: Stripe | null | undefined;

export function stripe(): Stripe | null {
  if (client === undefined) client = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null;
  return client;
}
