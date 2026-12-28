import { browser } from "$app/env";
import { readLocal, writeLocal } from "#lib/storage.ts";
import { isUuid } from "#lib/publicData.ts";

/**
 * Panier de la boutique en ligne : bouteilles par lot, gardées dans le localStorage du visiteur.
 * Vide côté serveur et jusqu'à `load()` (au montage de ce qui l'affiche, une seule lecture) : le rendu
 * serveur et la première hydratation montrent le même panier vide, puis le vrai s'affiche.
 * Plusieurs onglets partagent le même panier : il est relu avant chaque changement, et quand un autre
 * onglet le modifie.
 */

const KEY = "mz-shop-cart";
/** Bouteilles par lot au plus, dans le panier comme dans une commande (garde-fou de saisie). */
export const CART_MAX_PER_LOT = 120;

class Cart {
  items = $state<Record<string, number>>({});
  count = $derived(Object.values(this.items).reduce((n, q) => n + q, 0));

  private loaded = false;
  /** Dernier changement bien écrit : sinon (quota, navigation privée) le panier n'est qu'en mémoire. */
  private saved = true;

  /** `force` : relit le localStorage (page revenue du cache, panier vidé ailleurs entre-temps). */
  load(force = false) {
    if (!browser || (this.loaded && (!force || !this.saved))) return;
    if (!this.loaded) {
      /* `key` null : tout le stockage a été vidé. */
      window.addEventListener("storage", (e) => (e.key === KEY || e.key === null) && this.load(true));
    }
    this.loaded = true;
    const items: Record<string, number> = {};
    for (const [id, q] of Object.entries(readLocal<Record<string, unknown>>(KEY, {}) ?? {})) {
      if (isUuid(id) && Number.isInteger(q) && (q as number) > 0) items[id] = Math.min(q as number, CART_MAX_PER_LOT);
    }
    this.items = items;
  }

  /** Quantité d'un lot ; 0 le retire. */
  set(lotId: string, quantity: number) {
    this.load(true);
    const q = Math.max(0, Math.min(CART_MAX_PER_LOT, Math.floor(quantity)));
    const { [lotId]: _, ...rest } = this.items;
    /* Une quantité changée garde sa place : les lignes du panier ne bougent pas sous le clic. */
    this.items = q > 0 ? { ...this.items, [lotId]: q } : rest;
    this.save();
  }

  add(lotId: string, quantity = 1) {
    this.load(true);
    this.set(lotId, (this.items[lotId] ?? 0) + quantity);
  }

  clear() {
    this.items = {};
    this.save();
  }

  private save() {
    this.saved = writeLocal(KEY, this.items);
  }
}

export const cart = new Cart();
