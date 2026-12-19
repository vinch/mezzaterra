/**
 * Moyens de paiement tels que les textes les citent (site public et gestion). Module sans dépendance :
 * le site public l'importe sans charger $lib/sales.
 */

/** Paiement en ligne : ceux de Stripe Checkout (CHECKOUT_BASE dans $lib/server/stripe). */
export const ONLINE_PAYMENT_METHODS = "Bancontact, carte, Apple Pay ou Google Pay";

/** Paiement à la réception, au retrait ou à la livraison (boutique sans paiement en ligne). */
export const PAY_ON_DELIVERY_METHODS = "en espèces, par Payconiq ou par virement";

/** Moment du paiement à la réception selon le mode choisi : « à payer au retrait », « réglée à la livraison ». */
export function paidOnReceptionWhen(fulfilment: string): string {
  return fulfilment === "delivery" ? "à la livraison" : "au retrait";
}
