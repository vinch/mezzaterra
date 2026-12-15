import type { Cookies } from "@sveltejs/kit";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "$lib/database.types";
import { supabase } from "$lib/supabase";
import { isUuid } from "$lib/publicData";
import { toNumber } from "$lib/format";
import { LOT_LABEL_SELECT, lotLabel } from "$lib/products";

/**
 * Boutique en ligne : ouverte par l'interrupteur de /manage/shop, ou en aperçu pour qui a le cookie
 * posé par /apercu-boutique (lien donné dans la gestion). Fermée, le site garde « Commander » → contact.
 */

export const SHOP_PREVIEW_COOKIE = "mz_shop_preview";

export type ShopState = {
  open: boolean;
  /** Ouverte seulement pour cet aperçu (boutique encore fermée au public). */
  preview: boolean;
  pickupAddress: string | null;
  deliveryFee: number;
  /** Livraison offerte à partir de ce montant de bouteilles ; null : jamais. */
  freeDeliveryFrom: number | null;
  deliveryPostcodes: string[];
};

const CLOSED: ShopState = { open: false, preview: false, pickupAddress: null, deliveryFee: 0, freeDeliveryFrom: null, deliveryPostcodes: [] };

/** Jeton d'aperçu du cookie, s'il a la forme d'un uuid. */
export function previewToken(cookies: Cookies): string | undefined {
  const t = cookies.get(SHOP_PREVIEW_COOKIE);
  return t && isUuid(t) ? t : undefined;
}

/** État de la boutique pour ce visiteur ; fermée si la lecture échoue. */
export async function shopState(cookies: Cookies, token = previewToken(cookies)): Promise<ShopState> {
  const { data, error } = await supabase.rpc("public_shop_settings", { p_preview: token });
  const s = data?.[0];
  if (error || !s) return CLOSED;
  return {
    open: s.open,
    preview: s.preview,
    pickupAddress: s.pickup_address,
    deliveryFee: toNumber(s.delivery_fee),
    freeDeliveryFrom: s.free_delivery_from == null ? null : toNumber(s.free_delivery_from),
    deliveryPostcodes: s.delivery_postcodes,
  };
}

/** Libellé de chaque lot (« Domaine — Vin — 2024 »), pour Stripe et les alertes. */
export async function lotLabels(db: SupabaseClient<Database>, ids: string[]): Promise<Map<string, string>> {
  const { data } = await db.from("lot").select(`id, ${LOT_LABEL_SELECT}`).in("id", ids);
  return new Map((data ?? []).map((l) => [l.id, lotLabel(l as any)]));
}
