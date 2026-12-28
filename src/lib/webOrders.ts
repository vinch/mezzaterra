import { isSettled } from "./sales";
import { supabase } from "./supabase";

/** Modes réglables d'avance : payée ainsi, une commande à la réception reste à remettre au client. */
const PAID_AHEAD = ["stripe", "virement"];

/**
 * Commandes de la boutique encore à traiter : à encaisser ou à vérifier (vente « En attente », ou
 * « Livrée » sans être réglée), ou payées d'avance et pas encore remises (« Payée » : la marquer
 * « Livrée » ou « Clôturée » la retire du compte).
 */
export async function countWebOrdersToProcess(): Promise<number> {
  const { data, error } = await supabase
    .from("web_order")
    .select("status, sale!inner ( status, invoice_number, payment_method )")
    .in("sale.status", ["pending", "paid", "delivered"]);
  if (error) throw new Error(error.message);
  return data.filter(({ status, sale }) =>
    sale.status === "paid" ? status === "paid" || PAID_AHEAD.includes(sale.payment_method ?? "") : !isSettled(sale),
  ).length;
}

/** « 3 commandes en ligne à traiter ». */
export function webOrdersToProcessLabel(n: number): string {
  return `${n} commande${n > 1 ? "s" : ""} en ligne à traiter`;
}
