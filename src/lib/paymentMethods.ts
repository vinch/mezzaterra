/**
 * Moyens de paiement tels que les textes les citent (site public et gestion). Module sans dépendance :
 * le site public l'importe sans charger #lib/sales.ts.
 */

/** Paiement en ligne : ceux de Stripe Checkout (CHECKOUT_BASE dans #lib/server/stripe.ts). */
export const ONLINE_PAYMENT_METHODS = "Bancontact, carte, Apple Pay ou Google Pay";

/** Paiement à la réception de la commande (boutique sans paiement en ligne). */
export const PAY_ON_DELIVERY_METHODS = "en espèces, par Payconiq ou par virement";
