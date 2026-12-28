import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows, supabase } from "./supabase";
import type { Database } from "./database.types";
import { sortCustomersByLabel } from "./customerDisplay";
import { byProductType, compareLotsByProducer, LOT_LABEL_SELECT } from "./products";
import type { Country, Customer, Region, ProductType } from "./types";

/** Chargements partagés par les pages de l'admin. */

/** Clients triés par libellé (sélecteurs, autocomplétion). */
export async function fetchCustomers(): Promise<Customer[]> {
  const rows = await fetchAllRows<Customer>((from, to) => supabase.from("customer").select("*").order("id").range(from, to));
  return sortCustomersByLabel(rows);
}

/** Pays triés par nom (sélecteurs des référentiels). */
export async function fetchCountries(): Promise<Country[]> {
  const { data } = await supabase.from("country").select("*").order("name");
  return data || [];
}

/** Régions (avec leur pays) triées par nom. */
export async function fetchRegions(): Promise<Region[]> {
  const { data } = await supabase.from("region").select("*, country (*)").order("name");
  return data || [];
}

/** Types de produit (robes, fruités) dans l'ordre des listes : vins puis huiles, du fruité léger à l'intense. */
export async function fetchProductTypes(): Promise<ProductType[]> {
  const { data } = await supabase.from("product_type").select("*");
  return (data || []).sort(byProductType);
}

/** Lots des sélecteurs de produit, triés producteur → cuvée → année décroissante. */
export async function fetchPickerLots(): Promise<any[]> {
  const rows = await fetchAllRows<any>((from, to) =>
    supabase
      .from("lot")
      .select("*, product ( *, producer (*), appellation (*), product_type (*) )")
      .order("id")
      .range(from, to),
  );
  return rows.sort(compareLotsByProducer);
}

/**
 * Bouteilles en stock par lot (vue `inventory`), éventuellement limitées à quelques
 * lots. Lève une erreur plutôt que de renvoyer une carte vide : un échec afficherait
 * sinon tout le catalogue en rupture. `client` : celui d'un admin côté serveur (MCP).
 */
export async function fetchStockMap(lotIds?: string[], client: SupabaseClient<Database> = supabase): Promise<Map<string, number>> {
  const rows = await fetchAllRows<{ lot_id: string | null; quantity_on_hand: number | null }>((from, to) => {
    let query = client.from("inventory").select("lot_id, quantity_on_hand");
    if (lotIds) query = query.in("lot_id", lotIds);
    return query.order("lot_id").order("quantity_on_hand").range(from, to);
  });
  /* Plusieurs lignes pour un lot : quantités additionnées. */
  const stock = new Map<string, number>();
  for (const r of rows) {
    if (r.lot_id) stock.set(r.lot_id, (stock.get(r.lot_id) ?? 0) + (r.quantity_on_hand ?? 0));
  }
  return stock;
}

/**
 * Bouteilles réservées par lot : ventes « En attente » et commandes en ligne en cours de paiement. Elles
 * sont encore dans le stock physique (`fetchStockMap`) mais déjà promises. `exceptSale` : vente à ne pas
 * compter, celle qu'on modifie. Avant la migration 20261228150000 (PGRST202) : aucune réservation connue.
 */
export async function fetchReservedMap(exceptSale?: string, client: SupabaseClient<Database> = supabase): Promise<Map<string, number>> {
  const { data, error } = await client.rpc("admin_lot_reservations", { p_except_sale: exceptSale });
  if (error && error.code !== "PGRST202") throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.lot_id, r.quantity]));
}

/** Stock d'un lot ; null s'il est illisible (affiché comme tel, pas en rupture). */
export function lotStock(lotId: string): Promise<number | null> {
  return fetchStockMap([lotId])
    .then((stock) => stock.get(lotId) ?? 0)
    .catch(() => null);
}

/** Lignes d'articles (vente ou commande) : de quoi les libeller et les chiffrer. */
export const LINE_ITEMS_SELECT = `price, quantity, lot_id, lot ( ${LOT_LABEL_SELECT} )` as const;

/**
 * Lignes d'une vente ou d'une commande (`select` : LINE_ITEMS_SELECT, SALE_LINE_ITEMS_SELECT…).
 * Lève une erreur : une édition ouverte sans ses lignes les effacerait à l'enregistrement.
 */
export async function fetchLineItems(parent: "sale" | "order", id: string, select: string): Promise<any[]> {
  const { data, error } =
    parent === "sale"
      ? await supabase.from("sale_item").select(select).eq("sale_id", id)
      : await supabase.from("order_item").select(select).eq("order_id", id);
  if (error) throw new Error(error.message);
  return data || [];
}
