/**
 * Raisons d'un mouvement de stock (`stock_move.reason`), partagées par la fiche de stock d'un lot et
 * le serveur MCP. Une entrée (`in`) a une quantité positive, une sortie (`out`) négative.
 */
export const STOCK_REASONS = [
  { value: "purchase_in", label: "Achat", type: "in" },
  { value: "breakage_out", label: "Casse", type: "out" },
  { value: "gift_out", label: "Cadeau", type: "out" },
  { value: "tasting_out", label: "Dégustation", type: "out" },
  { value: "test_out", label: "Test interne", type: "out" },
  { value: "sale_out", label: "Vente payée", type: "out" },
] as const;

export type StockReason = (typeof STOCK_REASONS)[number];

export function stockReason(value: string): StockReason | undefined {
  return STOCK_REASONS.find((r) => r.value === value);
}

export function stockReasonLabel(value: string): string {
  return stockReason(value)?.label ?? value;
}

/** Quantité enregistrée : positive pour une entrée, négative pour une sortie, quel que soit le signe saisi. */
export function signedQuantity(value: string, quantity: number): number {
  return stockReason(value)?.type === "in" ? Math.abs(quantity) : -Math.abs(quantity);
}

/** « 1 réservée », « 4 réservées » : en cave mais déjà promises (ventes en attente, commandes en ligne). */
export function reservedLabel(n: number): string {
  return `${n} réservée${n > 1 ? "s" : ""}`;
}

/**
 * Suppression refusée d'un lot ou d'un produit (`what` : « ce millésime », « cette huile ») : phrase
 * claire s'il est encore utilisé (23503, clé étrangère), sinon l'erreur de la base.
 */
export function deleteErrorText(error: { code?: string; message: string }, what: string): string {
  return error.code === "23503"
    ? `Suppression refusée : ${what} sert encore ailleurs (mouvements de stock, ventes, commandes ou dégustations). Choisissez plutôt « Plus jamais disponible ».`
    : error.message;
}

/** « 1 bouteille », « 3 bouteilles » (un stock négatif garde son signe). */
export function bottlesLabel(n: number): string {
  return `${n} bouteille${Math.abs(n) > 1 ? "s" : ""}`;
}
