import { supabase } from "./supabase";

/**
 * Commandes de la boutique encore à traiter : leur vente est « En attente » (paiement à la réception à
 * encaisser, ou paiement en ligne à vérifier), ou payée en ligne et pas encore remise au client
 * (« Payée » : « Livrée » ou « Clôturée » la retire du compte).
 */
export async function countWebOrdersToProcess(): Promise<number> {
  const { data, error } = await supabase
    .from("web_order")
    .select("status, sale!inner ( status )")
    .in("sale.status", ["pending", "paid"]);
  if (error) throw new Error(error.message);
  return data.filter((o) => o.sale.status === "pending" || o.status === "paid").length;
}

/** « 3 commandes en ligne à traiter ». */
export function webOrdersToProcessLabel(n: number): string {
  return `${n} commande${n > 1 ? "s" : ""} en ligne à traiter`;
}
