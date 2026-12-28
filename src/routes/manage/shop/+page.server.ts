import { paymentBlocker } from "#lib/server/stripe.ts";
import type { PageServerLoad } from "./$types";

/** Seul le serveur sait si Stripe est prêt (clés) : raison de refuser le paiement en ligne, ou null. */
export const load: PageServerLoad = () => ({ paymentBlocker: paymentBlocker() });
