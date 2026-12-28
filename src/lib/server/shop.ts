import type { Cookies } from "@sveltejs/kit";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/database.types.ts";
import { supabase } from "#lib/supabase.ts";
import { isUuid } from "#lib/publicData.ts";
import { toNumber } from "#lib/format.ts";
import { LOT_LABEL_SELECT, lotLabel } from "#lib/products.ts";
import { customerDisplayLabel } from "#lib/customerDisplay.ts";
import { closeSession, paymentBlocker, stripe } from "#lib/server/stripe.ts";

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
  /** Paiement en ligne (Stripe) ; sinon à la réception (espèces, Payconiq, virement). */
  onlinePayment: boolean;
};

const CLOSED: ShopState = {
  open: false,
  preview: false,
  pickupAddress: null,
  deliveryFee: 0,
  freeDeliveryFrom: null,
  deliveryPostcodes: [],
  onlinePayment: false,
};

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
    /* Paiement en ligne demandé mais impossible à prendre : fermée, plutôt qu'un panier refusé au dernier clic. */
    open: s.open && !(s.online_payment && paymentBlocker()),
    preview: s.preview,
    pickupAddress: s.pickup_address,
    deliveryFee: toNumber(s.delivery_fee),
    freeDeliveryFrom: s.free_delivery_from == null ? null : toNumber(s.free_delivery_from),
    deliveryPostcodes: s.delivery_postcodes,
    onlinePayment: s.online_payment,
  };
}

/** Page de confirmation d'une commande. */
export function orderPath(orderId: string): string {
  return `/commande/${orderId}`;
}

/**
 * Le client revient au panier sans avoir payé : session Stripe fermée et stock libéré tout de suite, sinon
 * il buterait sur ses propres bouteilles réservées (31 à 40 min). Désignée par son identifiant ou par sa
 * tentative. `standing` : la commande tient (payée, ou à payer à la réception), le client doit la voir au
 * lieu d'en refaire une ; `released` : il n'en reste rien (ou elle n'a jamais existé) ; ni l'un ni
 * l'autre : base ou Stripe injoignable (session peut-être encore payable : la réservation reste).
 */
export async function releaseWebOrder(
  db: SupabaseClient<Database>,
  order: { id: string } | { attempt_id: string },
): Promise<{ standing: string | null; released: boolean }> {
  const { data, error: e } = await db.from("web_order").select("id, status, stripe_session_id").match(order).maybeSingle();
  /* 42703 : colonne attempt_id absente avant la migration 20261228151000, aucune tentative n'est suivie. */
  if (!data) return { standing: null, released: !e || e.code === "42703" };
  if (data.status === "expired") return { standing: null, released: true };
  if (data.status !== "open") return { standing: data.id, released: false };
  if (data.stripe_session_id) {
    const client = stripe();
    const session = client ? await closeSession(client, data.stripe_session_id) : "unknown";
    if (session === "complete") return { standing: data.id, released: false };
    if (session === "unknown") return { standing: null, released: false };
  }
  const { error } = await db.rpc("expire_web_order", { p_order_id: data.id });
  return { standing: null, released: !error };
}

/** Libellé de chaque lot (« Domaine — Vin — 2024 »), pour Stripe et les alertes. */
export async function lotLabels(db: SupabaseClient<Database>, ids: string[]): Promise<Map<string, string>> {
  const { data } = await db.from("lot").select(`id, ${LOT_LABEL_SELECT}`).in("id", ids);
  return new Map((data ?? []).map((l) => [l.id, lotLabel(l as any)]));
}

/** Ce qu'une alerte email dit d'un paiement ou d'une commande : client, titre et détails. */
export type AlertContext = { customer: string; title: string; details: string[] };

/** Alerte d'une commande en ligne : contenu, retrait ou livraison, coordonnées et message du client. */
export async function webOrderAlert(db: SupabaseClient<Database>, orderId: string): Promise<AlertContext> {
  const { data: o } = await db
    .from("web_order")
    .select("first_name, last_name, email, phone, fulfilment, address_line_1, zip_code, city, note, items, preview")
    .eq("id", orderId)
    .maybeSingle();
  if (!o) return { customer: "Client inconnu", title: "Commande en ligne", details: [] };
  const items = (o.items ?? []) as { lot_id: string; quantity: number }[];
  const labels = await lotLabels(db, items.map((i) => i.lot_id));
  return {
    customer: customerDisplayLabel(o),
    title: o.preview ? "Commande en ligne (aperçu)" : "Commande en ligne",
    details: [
      ...items.map((i) => `${i.quantity} × ${labels.get(i.lot_id) ?? "produit"}`),
      o.fulfilment === "delivery" ? `Livraison : ${o.address_line_1}, ${o.zip_code} ${o.city}` : "Retrait",
      [o.email, o.phone].filter(Boolean).join(" · "),
      ...(o.note ? [`Message : ${o.note}`] : []),
    ],
  };
}
