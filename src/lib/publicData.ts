import { error as httpError } from "@sveltejs/kit";
import { timeoutSignal } from "./async";
import { fetchAllRows, supabase } from "./supabase";
import { LOT_PUBLIC_SELECT } from "./products";
import { DEFAULT_KIND, PRODUCT_KIND_LIST, type ProductKind } from "./productKinds";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Identifiant de page plausible (évite d'interroger la base pour une URL fantaisiste). */
export function isUuid(id: string): boolean {
  return UUID.test(id);
}

export type Availability = { in_stock: boolean; low_stock: boolean };
/** Disponibilité d'un lot d'après son identifiant. */
export type AvailabilityOf = (lotId: string) => Availability;

const SOLD_OUT: Availability = { in_stock: false, low_stock: false };

/**
 * Disponibilité publique par lot ; `null` si la fonction SQL n'est pas (encore) déployée.
 * Un lot absent de la vue `inventory` (aucun mouvement de stock) est épuisé, comme
 * dans la liste des produits de l'admin.
 * `lotIds` : seulement ces lots (panier).
 */
export async function fetchAvailability(lotIds?: string[]): Promise<AvailabilityOf | null> {
  try {
    /* Paginé : une ligne tronquée par la limite PostgREST passerait pour épuisée. */
    const rows = await fetchAllRows<{ lot_id: string; in_stock: boolean; low_stock: boolean }>((a, b) => {
      const q = supabase.rpc("public_lot_availability");
      return (lotIds ? q.in("lot_id", lotIds) : q).order("lot_id").range(a, b);
    });
    const byLot = new Map(rows.map((r) => [r.lot_id, { in_stock: r.in_stock, low_stock: r.low_stock }]));
    return (lotId) => byLot.get(lotId) ?? SOLD_OUT;
  } catch {
    return null;
  }
}

/**
 * Types de produit à présenter sur le site : le vin toujours, les autres dès qu'un de leurs lots est
 * au catalogue public (pas de lien « Nos huiles » vers une page vide).
 */
export async function fetchCatalogKinds(): Promise<ProductKind[]> {
  try {
    /* Un lot suffit : une petite requête par autre type de produit, en parallèle. */
    const others = await Promise.all(
      PRODUCT_KIND_LIST.filter((k) => k.key !== DEFAULT_KIND).map(async (k) => {
        const { data } = await supabase
          .from("lot")
          .select("id, product!inner ( kind, producer!inner ( hidden ) )")
          .eq("product.kind", k.key)
          .eq("product.producer.hidden", false)
          .is("discontinued_at", null)
          .limit(1);
        return data?.length ? [k.key] : [];
      }),
    );
    return [DEFAULT_KIND, ...others.flat()];
  } catch {
    return [DEFAULT_KIND];
  }
}

/** Plusieurs contenants présentés ensemble : en stock si l'un l'est, « dernières bouteilles » si tous ceux en stock le sont. */
export function combinedAvailability(of: AvailabilityOf | null, lots: { id: string }[]): Availability | null {
  if (!of) return null;
  const inStock = lots.map((l) => of(l.id)).filter((a) => a.in_stock);
  return { in_stock: inStock.length > 0, low_stock: inStock.length > 0 && inStock.every((a) => a.low_stock) };
}

/** Contenant vers lequel mène une carte : le premier en stock, sinon le plus petit. */
export function firstAvailable<T extends { id: string }>(of: AvailabilityOf | null, lots: T[]): T {
  return (of && lots.find((l) => of(l.id).in_stock)) || lots[0];
}

export type SeatInfo = { capacity: number | null; seats_taken: number; seats_left: number | null };

/** Places des réservations en ligne confirmées. */
export function onlineSeats(registrations: { status: string; seats: number }[]): number {
  return registrations.filter((r) => r.status === "confirmed").reduce((n, r) => n + r.seats, 0);
}

type RegistrationSeats = { status: string; seats: number; customer_id: string | null };

/** Réservation confirmée et rattachée à un client : elle figure parmi les participants. */
export function isParticipantRegistration(r: RegistrationSeats): r is RegistrationSeats & { customer_id: string } {
  return r.status === "confirmed" && r.customer_id != null;
}

/** Places réservées en ligne (confirmées) par client participant. */
export function onlineSeatsByCustomer(registrations: RegistrationSeats[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of registrations.filter(isParticipantRegistration)) m.set(r.customer_id, (m.get(r.customer_id) ?? 0) + r.seats);
  return m;
}

/**
 * Places prises (même règle que tasting_seats_taken en SQL) : celles de chaque participant
 * (participant_seats), plus les réservations confirmées pas encore rattachées à un client.
 */
export function seatsTaken(
  participants: { customer_id: string; seats: number }[],
  registrations: RegistrationSeats[],
): number {
  const online = onlineSeatsByCustomer(registrations);
  const unlinked = onlineSeats(registrations.filter((r) => r.customer_id == null));
  return participants.reduce((n, p) => n + (online.get(p.customer_id) ?? p.seats), unlinked);
}

export function placesLabel(n: number): string {
  return `${n} place${n > 1 ? "s" : ""}`;
}

/**
 * Comment un participant est rattaché à la dégustation, avec ses places (même règle que
 * participant_seats en SQL) : réservation en ligne, sinon tasting_customer.seats.
 */
export function participantOrigin(onlineSeats: number | undefined, seats: number): string {
  if (onlineSeats) return `Réservation en ligne · ${placesLabel(onlineSeats)}`;
  if (seats === 0) return "« J’en veux » pendant la soirée";
  return `Ajouté à la main · ${placesLabel(seats)}`;
}

export async function fetchSeats(tastingId: string): Promise<SeatInfo | null> {
  try {
    const { data, error } = await supabase.rpc("tasting_availability", { p_tasting_id: tastingId });
    if (error || !data?.length) return null;
    return data[0];
  } catch {
    return null;
  }
}

/**
 * Colonnes d'une dégustation lisibles par les visiteurs : sans les notes internes ni le lieu (un repère
 * interne). `anon` n'a de droit que sur elles (migration 20261228135000) : un `select("*")` du site sur
 * `tasting` échoue. Une nouvelle colonne publique s'ajoute aux deux endroits.
 */
export const TASTING_PUBLIC_COLUMNS =
  "id, name, date, start_time, price, capacity, description, is_private, live_position" as const;

/** Requête des lots d'une dégustation, dans l'ordre de passage. */
const tastingLots = (tastingId: string) =>
  supabase
    .from("tasting_lot")
    .select(`order, lot ( ${LOT_PUBLIC_SELECT} )`)
    .eq("tasting_id", tastingId)
    .order("order");

const lotsOf = (links: any[] | null): any[] => (links || []).map((l) => l.lot).filter(Boolean);

/** Déroulé à jour d'une dégustation déjà affichée ; null si la lecture échoue (on garde alors l'ancien). */
export async function fetchTastingLots(tastingId: string): Promise<any[] | null> {
  try {
    const { data, error } = await tastingLots(tastingId).abortSignal(timeoutSignal(8000));
    return error ? null : lotsOf(data);
  } catch {
    return null;
  }
}

/** Dégustation + lots dans l'ordre de passage. `internal` (gestion) : avec les colonnes cachées aux visiteurs. */
export async function fetchTastingWithLots(
  tastingId: string,
  opts: { reveal?: (date: string) => boolean; internal?: boolean } = {},
) {
  /* Sans condition de dévoilement, les lots se lisent en même temps que la dégustation. */
  const [{ data: tasting, error }, eagerLinks] = await Promise.all([
    (opts.internal ? supabase.from("tasting").select("*") : supabase.from("tasting").select(TASTING_PUBLIC_COLUMNS)).eq("id", tastingId).maybeSingle(),
    opts.reveal ? null : tastingLots(tastingId),
  ]);

  if (error) return { tasting: null, lots: [] as any[], error: error.message };
  if (!tasting) return { tasting: null, lots: [] as any[], error: null };

  /* Lots encore secrets : on ne les charge pas, seulement le type de chacun (« 8 vins à découvrir »). */
  if (opts.reveal && !opts.reveal(tasting.date)) {
    const { data: hidden } = await supabase.from("tasting_lot").select("lot ( product ( kind ) )").eq("tasting_id", tastingId);
    const hiddenProducts = (hidden || []).map((h: any) => h.lot?.product ?? null);
    return { tasting, lots: [] as any[], hiddenCount: hiddenProducts.length, hiddenProducts, error: null };
  }

  const { data: links, error: linksError } = eagerLinks ?? (await tastingLots(tastingId));

  if (linksError) console.error("Erreur chargement des produits :", linksError);

  return { tasting, lots: lotsOf(links), hiddenCount: 0, error: null };
}

/** Chargeur des pages publiques d'une dégustation : 404 pour une adresse fantaisiste ou une dégustation absente. */
export async function loadTasting(id: string, opts: { reveal?: (date: string) => boolean } = {}) {
  if (!isUuid(id)) throw httpError(404, "Page introuvable");
  let res;
  try {
    res = await fetchTastingWithLots(id, opts);
  } catch {
    return { tasting: null, lots: [] as any[], hiddenCount: 0, error: "Impossible de charger la dégustation" };
  }
  if (!res.tasting && !res.error) throw httpError(404, "Dégustation introuvable");
  return res;
}

/** Adresse des dégustations publiques. Le champ « Lieu » d'une dégustation est un repère interne (« Grange »). */
export const TASTING_ADDRESS = "16 Rue Belle Tête, 7190 Ecaussinnes";

/** Nom public d'une dégustation. */
export function tastingTitle(t: { name?: string | null } | null | undefined): string {
  return t?.name?.trim() || "Dégustation Mezzaterra";
}

/** Dégustation privée (chez un client, en externe) : absente des listes publiques. */
export function isPrivateTasting(t: { is_private?: boolean | null } | null | undefined): boolean {
  return t?.is_private === true;
}
