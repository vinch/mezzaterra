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
/** Commande de ce navigateur dont la confirmation n'a pas encore été vue : elle seule vide le panier. */
const ORDER_KEY = "mz-shop-order";

const readAttempt = () => readLocal<Attempt | null>(ATTEMPT_KEY, null, "sessionStorage");

/** Oublie la tentative : la prochaine commande en sera une nouvelle. */
export function forgetAttempt() {
  writeLocal(ATTEMPT_KEY, null, "sessionStorage");
}

/** Identifiant à envoyer pour ce contenu (articles, coordonnées) : le même tant que rien ne change. */
export function attemptFor(content: string): string {
  const current = readAttempt();
  if (current?.content === content) return current.id;
  const id = crypto.randomUUID();
  writeLocal(ATTEMPT_KEY, { id, content } satisfies Attempt, "sessionStorage");
  return id;
}

/** Commande créée (ou retrouvée) : retenue jusqu'à sa page de confirmation. */
export function awaitConfirmation(orderId: string) {
  writeLocal(ORDER_KEY, orderId);
}

/**
 * Tentative précédente laissée en plan (`content` : sauf si c'est la même commande) : son paiement est
 * fermé et ses bouteilles libérées. Renvoie l'adresse de confirmation si cette commande est en fait passée
 * (payée, ou à payer à la réception).
 */
export async function leaveAttempt(content?: string): Promise<string | null> {
  const attempt = readAttempt();
  if (!attempt || attempt.content === content) return null;
  try {
    const res = await fetch("/api/order", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attempt_id: attempt.id }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { released: boolean; id?: string; url?: string };
    if (body.id) awaitConfirmation(body.id);
    if (body.released) forgetAttempt();
    return body.url ?? null;
  } catch {
    /* Réseau coupé : la tentative reste, un nouvel essai identique retrouvera sa commande. */
    return null;
  }
}

/** Page de confirmation ouverte : la tentative est finie ; `ordered` : le panier est vidé, une seule fois. */
export function confirmOrder(orderId: string, ordered: boolean) {
  forgetAttempt();
  if (readLocal<string | null>(ORDER_KEY, null) !== orderId) return;
  writeLocal(ORDER_KEY, null);
  if (ordered) cart.clear();
}
