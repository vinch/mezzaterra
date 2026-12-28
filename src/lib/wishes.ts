import { NEW_ROW, fetchAllRows, supabase } from "./supabase";
import { todayIso } from "./dates";
import { fetchStockMap } from "./manageData";
import { LOT_LABEL_SELECT, lotLabel } from "./products";
import { itemsSubtotal, quantitiesByLot } from "./sales";
import { bottlesLabel } from "./stock";

/**
 * Demandes publiques dans la gestion : « J'en veux » transformés en ventes « En attente »,
 * réservations en ligne confirmées, messages du formulaire de contact.
 * Aucune vente n'est passée en « Payée » ici : le déstockage reste déclenché depuis /manage/sales.
 */

export type ContactInput = {
  first_name: string;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
};

export type WishItem = { lot_id: string; quantity: number };

export type WishRequest = {
  id: string;
  tasting_id: string | null;
  source: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  items: WishItem[];
  message: string | null;
  status: string;
  sale_id: string | null;
  created_at: string;
};

/** Montant d'une ligne de demande au prix catalogue ; null si le prix de vente manque. */
export function wishLineTotal(item: WishItem, prices: Map<string, number>): number | null {
  const price = prices.get(item.lot_id);
  return price ? item.quantity * price : null;
}

/** Montant d'une demande (ou d'une pré-commande du mode dégustation) ; null si un prix de vente manque. */
export function wishTotal(w: { items: unknown }, prices: Map<string, number>): number | null {
  return wishItems(w.items).reduce<number | null>((sum, i) => {
    const line = wishLineTotal(i, prices);
    return sum == null || line == null ? null : sum + line;
  }, 0);
}

/**
 * Client existant (même email, sinon même téléphone) ou nouveau client : même fonction SQL
 * que pour les réservations en ligne (find_or_create_customer).
 */
export async function findOrCreateCustomer(input: ContactInput): Promise<string> {
  const { data, error } = await supabase.rpc("admin_find_or_create_customer", {
    p_first_name: input.first_name,
    p_last_name: input.last_name ?? "",
    p_email: input.email ?? "",
    p_phone: input.phone ?? "",
  });
  if (error || !data) throw new Error(error?.message || "Création du client impossible");
  return data;
}

/**
 * Lie à la dégustation le client d'un « J'en veux » (ignore le doublon). Sans place : il était
 * déjà dans la salle, souvent comme accompagnant d'une réservation.
 */
export async function linkCustomerToTasting(tastingId: string, customerId: string) {
  const { error } = await supabase
    .from("tasting_customer")
    .insert({ tasting_id: tastingId, customer_id: customerId, seats: 0 });
  if (error && error.code !== "23505") throw new Error(error.message);
}

export function wishItems(raw: unknown): WishItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r: any) => ({ lot_id: String(r?.lot_id || ""), quantity: Number(r?.quantity) || 0 }))
    .filter((r) => r.lot_id && r.quantity > 0);
}

/** Lots d'une demande relus en base : prix du moment, et de quoi les nommer. */
async function wishLots(ids: string[]) {
  const { data, error } = await supabase.from("lot").select(`id, price, ${LOT_LABEL_SELECT}`).in("id", ids);
  if (error) throw new Error(error.message);
  return new Map(data.map((l) => [l.id, l]));
}

/**
 * Alerte à montrer avant de créer la vente quand le stock ne suffit pas (« il manque 2 bouteilles de… »),
 * bouteilles des ventes en attente déduites : leur stock n'est pas encore sorti. null si tout est là.
 */
export async function wishStockWarning(wish: WishRequest): Promise<string | null> {
  const wanted = quantitiesByLot(wishItems(wish.items));
  const ids = [...wanted.keys()];
  if (!ids.length) return null;
  try {
    const [stock, pending] = await Promise.all([
      fetchStockMap(ids),
      fetchAllRows<{ lot_id: string | null; quantity: number }>((from, to) =>
        supabase
          .from("sale_item")
          .select("lot_id, quantity, sale!inner ( status )")
          .eq("sale.status", "pending")
          .in("lot_id", ids)
          .order("id")
          .range(from, to),
      ).then(quantitiesByLot),
    ]);
    const short = [...wanted]
      .map(([id, asked]) => {
        const inStock = stock.get(id) ?? 0;
        const reserved = pending.get(id) ?? 0;
        return { id, asked, inStock, reserved, missing: asked - Math.max(0, inStock - reserved) };
      })
      .filter((s) => s.missing > 0);
    if (!short.length) return null;
    const lots = await wishLots(ids);
    const lines = short.map((s) => {
      const reserved = s.reserved ? `, dont ${s.reserved} dans des ventes en attente` : "";
      return `il manque ${bottlesLabel(s.missing)} de ${lotLabel(lots.get(s.id))} (${s.inStock} en stock${reserved}, ${s.asked} demandée${s.asked > 1 ? "s" : ""})`;
    });
    return `Attention : ${lines.join(" ; ")}.`;
  } catch (e) {
    console.error(e);
    return "Attention : stock illisible pour l’instant, impossible de vérifier qu’il suffit.";
  }
}

/**
 * Crée une vente « En attente » à partir d'une demande, au prix catalogue du lot, relu en base.
 * Refuse si un prix manque : la vente serait à 0 €. Retourne l'id de la vente.
 */
export async function createSaleFromWish(wish: WishRequest, tastingName?: string | null): Promise<string> {
  const items = wishItems(wish.items);
  if (!items.length) throw new Error("La demande ne contient aucun produit.");
  if (wish.sale_id) throw new Error("Cette demande a déjà donné une vente : ignorez-la.");

  const [{ data: fresh, error: wishError }, lots] = await Promise.all([
    supabase.from("wish_request").select("items").eq("id", wish.id).maybeSingle(),
    wishLots(items.map((i) => i.lot_id)),
  ]);
  if (wishError) throw new Error(wishError.message);
  /* L'invité peut renvoyer sa commande tant qu'elle n'est pas traitée : on ne vend pas l'ancienne. */
  if (JSON.stringify(wishItems(fresh?.items)) !== JSON.stringify(items)) {
    throw new Error("L’invité vient de modifier sa commande : vérifiez-la, puis créez la vente.");
  }
  const unpriced = items.filter((i) => !(Number(lots.get(i.lot_id)?.price) > 0));
  if (unpriced.length) {
    const names = unpriced.map((i) => (lots.has(i.lot_id) ? lotLabel(lots.get(i.lot_id)) : "un produit supprimé"));
    throw new Error(`Prix de vente manquant : ${names.join(", ")}. Ajoutez-le sur la fiche du produit, puis créez la vente.`);
  }

  const customerId = await findOrCreateCustomer(wish);
  if (wish.tasting_id) await linkCustomerToTasting(wish.tasting_id, customerId);

  const lines = items.map((i) => ({
    lot_id: i.lot_id,
    quantity: i.quantity,
    price: Number(lots.get(i.lot_id)!.price),
  }));
  const total = itemsSubtotal(lines);

  const noteParts = [
    wish.source === "live" ? `Demande « J'en veux »${tastingName ? ` — ${tastingName}` : ""}` : "Demande depuis le site",
    wish.message?.trim(),
  ].filter(Boolean);

  /* Vente, lignes et demande marquée « traitée » en une transaction (fonction SQL save_sale). */
  const { data: saleId, error } = await supabase.rpc("save_sale", {
    p_sale_id: NEW_ROW,
    p_sale: {
      date: todayIso(),
      customer_id: customerId,
      total_price: total,
      note: noteParts.join("\n"),
      tasting_id: wish.tasting_id,
    },
    p_items: lines,
    p_wish_id: wish.id,
  });
  if (error || !saleId) throw new Error(error?.message || "Création de la vente impossible");

  return saleId;
}

/** Ignore une demande ou la remet à traiter ; refusé si elle a déjà donné une vente (page pas à jour). */
export async function setWishStatus(id: string, status: "new" | "dismissed") {
  const update = supabase.from("wish_request").update({ status }).eq("id", id);
  const { data, error } = await (status === "new" ? update.is("sale_id", null) : update.neq("status", "done")).select("id");
  if (error) throw new Error(error.message);
  if (!data.length) throw new Error("Cette demande a déjà donné une vente : son statut ne change plus.");
}

/**
 * Réservation en ligne → client + participant (fonction SQL confirm_tasting_registration).
 * Les réservations confirmées sont rattachées dès l'inscription : ceci sert à la liste d'attente,
 * à rétablir une réservation annulée et au cas rare où le rattachement automatique a échoué.
 */
export async function confirmRegistration(registrationId: string) {
  const { error } = await supabase.rpc("confirm_tasting_registration", { p_registration_id: registrationId });
  if (error) throw new Error(error.message);
}

/** Retire une personne de la liste d'attente : elle ne garde plus de place libre. */
export async function removeFromWaitlist(registrationId: string) {
  const { data, error } = await supabase
    .from("tasting_registration")
    .update({ status: "cancelled" })
    .eq("id", registrationId)
    .eq("status", "waitlist")
    .select("id");
  if (error) throw new Error(error.message);
  if (!data.length) throw new Error("Cette personne n’est plus en liste d’attente.");
}

/** Réservations en liste d'attente des dégustations à venir (aujourd'hui compris) : à confirmer ou à retirer. */
export async function countWaitlist(): Promise<number> {
  const { count } = await supabase
    .from("tasting_registration")
    .select("id, tasting!inner ( date )", { count: "exact", head: true })
    .eq("status", "waitlist")
    .gte("tasting.date", todayIso());
  return count ?? 0;
}

/** Message du formulaire de contact du site (table contact_message). */
export type ContactMessage = {
  id: string;
  reason: string;
  subject: string | null;
  first_name: string;
  last_name: string | null;
  email: string;
  phone: string | null;
  page: string | null;
  message: string;
  status: string;
  created_at: string;
};

export async function setContactStatus(id: string, status: "new" | "done") {
  const { error } = await supabase.from("contact_message").update({ status }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Demandes à traiter : « J'en veux » et messages du site (compteur de la barre latérale, tableau de bord). */
export async function countNewRequests(): Promise<{ wishes: number; messages: number }> {
  const [wishes, messages] = await Promise.all([
    supabase.from("wish_request").select("id", { count: "exact", head: true }).eq("status", "new"),
    supabase.from("contact_message").select("id", { count: "exact", head: true }).eq("status", "new"),
  ]);
  return { wishes: wishes.count ?? 0, messages: messages.count ?? 0 };
}
