import { readLocal, writeLocal } from "#lib/storage.ts";
import { cart } from "#lib/cart.svelte.ts";

/**
 * Tentative de commande de cet onglet (panier → /api/order). Son identifiant part avec la commande :
 * renvoyée après une réponse perdue, elle retrouve la commande déjà créée. Gardée jusqu'à la confirmation,
 * ou jusqu'à ce que le client revienne au panier sans avoir payé. Par onglet : ouvrir le panier dans un
 * autre onglet ne ferme pas le paiement en cours dans celui-ci.
 */
type Attempt = { id: string; content: string };

const ATTEMPT_KEY = "mz-shop-attempt";
/** Commandes de ce navigateur dont la confirmation n'a pas encore été vue : elles seules vident le panier. */
const ORDERS_KEY = "mz-shop-orders";

const readOrders = () => readLocal<string[]>(ORDERS_KEY, []);
const readAttempt = () => readLocal<Attempt | null>(ATTEMPT_KEY, null, "sessionStorage");

/** Oublie la tentative : la prochaine commande en sera une nouvelle. */
export function forgetAttempt() {
  writeLocal(ATTEMPT_KEY, null, "sessionStorage");
}

/**
 * Identifiant à envoyer pour ce contenu (articles, coordonnées) : le même tant que rien ne change. null sur
 * un vieux navigateur qui ne sait pas en tirer un : la commande part comme avant, sans cette protection.
 */
export function attemptFor(content: string): string | null {
  const current = readAttempt();
  if (current?.content === content) return current.id;
  if (typeof crypto.randomUUID !== "function") return null;
  const id = crypto.randomUUID();
  writeLocal(ATTEMPT_KEY, { id, content } satisfies Attempt, "sessionStorage");
  return id;
}

/** Commande créée (ou retrouvée) : retenue jusqu'à sa page de confirmation. */
export function awaitConfirmation(orderId: string) {
  /* Les plus récentes suffisent : une commande jamais payée n'a pas de confirmation à voir. */
  writeLocal(ORDERS_KEY, [...readOrders().filter((id) => id !== orderId), orderId].slice(-10));
}

/**
 * Tentative précédente laissée en plan (`content` : sauf si c'est la même commande) : son paiement est
 * fermé et ses bouteilles libérées. `left` : il n'en reste rien ; `url` : adresse de confirmation, si cette
 * commande est en fait passée (payée, ou à payer à la réception) ; ni l'un ni l'autre : on ne sait pas
 * (réseau, Stripe injoignable), la tentative est gardée.
 */
export async function leaveAttempt(content?: string): Promise<{ left: boolean; url?: string }> {
  const attempt = readAttempt();
  if (!attempt || attempt.content === content) return { left: true };
  try {
    const res = await fetch("/api/order", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attempt_id: attempt.id }),
    });
    if (!res.ok) return { left: false };
    const body = (await res.json()) as { released: boolean; id?: string; url?: string };
    if (body.id) awaitConfirmation(body.id);
    if (body.released) forgetAttempt();
    return { left: body.released, url: body.url };
  } catch {
    return { left: false };
  }
}

/** Page de confirmation ouverte : la tentative est finie ; `ordered` : le panier est vidé, une seule fois. */
export function confirmOrder(orderId: string, ordered: boolean) {
  forgetAttempt();
  const orders = readOrders();
  if (!orders.includes(orderId)) return;
  writeLocal(ORDERS_KEY, orders.filter((id) => id !== orderId));
  if (ordered) cart.clear();
}
