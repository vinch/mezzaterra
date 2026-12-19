import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "$lib/database.types";
import { fetchStockMap } from "$lib/manageData";
import { appellationText, isDiscontinued, lotLabel, lotLabelSelect, productTypeLabel } from "$lib/products";
import { kindInfo } from "$lib/productKinds";
import { itemsSubtotal, PAYMENT_METHOD_OPTIONS, paymentMethodLabel, quantitiesByLot } from "$lib/sales";
import { escapeLike, fetchAllRows, NEW_ROW } from "$lib/supabase";
import { customerDisplayLabel, lastNameLike, namesakes, phoneKey } from "$lib/customerDisplay";
import { formatDate, formatEUR } from "$lib/format";
import { errorMessage } from "$lib/async";
import { bottlesLabel, signedQuantity, STOCK_REASONS, stockReasonLabel } from "$lib/stock";
import { fuzzySearch } from "./match";

/**
 * Outils du serveur MCP Mezzaterra, pour les admins qui gèrent à la voix (app Claude) : retrouver un
 * produit ou un client, sortir ou entrer du stock, créer un client ou une vente. Chaque écriture
 * demande un identifiant exact, donné par une recherche : un nom mal compris ne touche jamais au
 * mauvais lot. Les règles restent celles de la base (RLS, fonctions SQL save_sale, assert_admin).
 */

type Db = SupabaseClient<Database>;

const INSTRUCTIONS = `Gestion de Mezzaterra (import de vins et d'huiles d'olive des Abruzzes), pour ses admins, souvent à la voix.
- Avant toute écriture, retrouve le lot avec find_products et le client avec find_customers. Les noms dictés sont souvent mal transcrits : la recherche les tolère.
- Si plusieurs lots ou clients correspondent (autre année, autre contenant, homonyme), demande lequel avant d'écrire. N'en choisis jamais un au hasard.
- Une écriture faite, répète ce qui a été enregistré, en une phrase courte.
- Réponds en français.`;

/** Lot tel que les outils le décrivent. */
type LotRow = {
  id: string;
  price: number | null;
  discontinued_at: string | null;
  year: number | null;
  production_year: number;
  volume_ml: number;
  product: {
    kind: string;
    name: string | null;
    producer: { name: string } | null;
    appellation: { name: string; label: { name: string } | null } | null;
    product_type: { name: string; kind: string } | null;
  } | null;
};

const LOT_SELECT = `id, price, discontinued_at, ${lotLabelSelect("product_type ( name, kind )")}`;

/** Ce que find_products compare à la recherche : libellé, appellation (masquée par un nom de cuvée), robe et type. */
function lotSearchText(lot: LotRow): string {
  return [lotLabel(lot), appellationText(lot.product?.appellation), productTypeLabel(lot.product?.product_type), kindInfo(lot.product).label].join(" ");
}

/** Au plus `max` résultats : « 15 lots sur 27 » quand la liste est coupée, pour que Claude fasse préciser. */
function shown<T>(found: T[], max: number, noun: string): { items: T[]; heading: string } {
  const items = found.slice(0, max);
  return {
    items,
    heading:
      found.length > max
        ? `${max} ${noun} sur ${found.length} (liste coupée : fais préciser l'année, le producteur ou le nom)`
        : `${found.length} ${noun}`,
  };
}

function text(body: string): CallToolResult {
  return { content: [{ type: "text", text: body }] };
}

function failure(message: string): CallToolResult {
  return { ...text(message), isError: true };
}

/** Texte saisi, sans espaces autour ; null s'il est vide. */
function clean(value: string | undefined): string | null {
  return value?.trim() || null;
}

/** Une ligne par lot : « - Gioia del Sole — Cerasuolo — 2024 · 14,00 € · stock 12 (lot_id: …) ». */
function lotList(lots: LotRow[], stock: Map<string, number>): string {
  return lots
    .map((lot) => {
      const parts = [lotLabel(lot), lot.price != null ? formatEUR(lot.price) : "sans prix", `stock ${stock.get(lot.id) ?? 0}`];
      if (isDiscontinued(lot)) parts.push("plus disponible");
      return `- ${parts.join(" · ")} (lot_id: ${lot.id})`;
    })
    .join("\n");
}

function fetchLots(db: Db, ids?: string[]): Promise<LotRow[]> {
  return fetchAllRows<LotRow>((from, to) => {
    let query = db.from("lot").select(LOT_SELECT);
    if (ids) query = query.in("id", ids);
    return query.order("id").range(from, to);
  });
}

/** Date du jour à Bruxelles (le serveur tourne en UTC). */
async function today(db: Db): Promise<string> {
  const { data, error } = await db.rpc("brussels_today");
  if (error || !data) throw new Error(error?.message || "Date du jour indisponible");
  return data;
}

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date au format AAAA-MM-JJ")
  .optional()
  .describe("Date au format AAAA-MM-JJ. Par défaut : aujourd'hui.");

/** Raisons qu'un admin saisit à la main : la sortie d'une vente vient de son passage à « Payée ». */
const MANUAL_REASONS = STOCK_REASONS.filter((r) => r.value !== "sale_out");

/**
 * Une réponse perdue (réseau mobile) fait redicter ou relancer la même écriture : un mouvement ou une
 * vente identique enregistré depuis moins de ce délai est signalé au lieu d'être créé une seconde fois.
 */
const REPEAT_MINUTES = 2;
const confirmRepeat = z
  .boolean()
  .optional()
  .describe("true seulement si l'admin confirme qu'il s'agit bien d'une seconde opération identique.");

function sinceRepeatWindow(): string {
  return new Date(Date.now() - REPEAT_MINUTES * 60_000).toISOString();
}

/** Un mouvement saisi par erreur s'annule pendant ce délai ; au-delà, on corrige depuis la gestion. */
const UNDO_HOURS = 24;

type CustomerRow = Pick<
  Database["public"]["Tables"]["customer"]["Row"],
  "id" | "first_name" | "last_name" | "company_name" | "email" | "phone_number" | "city"
>;
/** Colonnes de CustomerRow : de quoi chercher et décrire un client. */
const CUSTOMER_SELECT = "id, first_name, last_name, company_name, email, phone_number, city";

/** « Marie Dupont — marie@… · 0470… · Soignies (customer_id: …) ». */
function describeCustomer(c: CustomerRow): string {
  const contact = [c.email, c.phone_number, c.city].filter(Boolean).join(" · ");
  return `${customerDisplayLabel(c)}${contact ? ` — ${contact}` : ""} (customer_id: ${c.id})`;
}

function fetchCustomerRows(db: Db, withPhoneOnly = false): Promise<CustomerRow[]> {
  return fetchAllRows<CustomerRow>((from, to) => {
    let query = db.from("customer").select(CUSTOMER_SELECT);
    if (withPhoneOnly) query = query.not("phone_number", "is", null);
    return query.order("id").range(from, to);
  });
}

function customerList(customers: CustomerRow[]): string {
  return customers.map((c) => `- ${describeCustomer(c)}`).join("\n");
}

export function createMezzaterraServer(db: Db, origin: string): McpServer {
  const server = new McpServer({ name: "mezzaterra", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  /* Toute erreur imprévue (réseau, RLS) revient à Claude comme un échec lisible, pas comme une panne du serveur. */
  const safe =
    <A>(run: (args: A) => Promise<CallToolResult>) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        return await run(args);
      } catch (e) {
        return failure(errorMessage(e));
      }
    };

  server.registerTool(
    "find_products",
    {
      title: "Chercher un produit",
      description:
        "Cherche les lots (un vin ou une huile, une année, un contenant) par producteur, cuvée, appellation ou année. Donne pour chacun son prix, son stock et son lot_id. Passe seulement les mots utiles (« chiarasolo 2022 »). Plusieurs résultats proches : demande lequel avant d'écrire.",
      inputSchema: z.object({
        query: z.string().describe("Producteur, cuvée, appellation et/ou année, tels que dictés."),
        include_unavailable: z
          .boolean()
          .optional()
          .describe("Inclure les lots marqués « plus disponible ». Par défaut : non."),
      }),
      annotations: { readOnlyHint: true },
    },
    safe(async ({ query, include_unavailable }) => {
      const [lots, stock] = await Promise.all([fetchLots(db), fetchStockMap(undefined, db)]);
      const candidates = include_unavailable ? lots : lots.filter((l) => !isDiscontinued(l));
      const found = fuzzySearch(candidates, query, lotSearchText);
      if (found.length) {
        const { items, heading } = shown(found, 15, "lot(s)");
        return text(`${heading} pour « ${query} » :\n${lotList(items, stock)}`);
      }
      const inStock = candidates.filter((l) => (stock.get(l.id) ?? 0) > 0);
      return text(`Aucun lot ne ressemble à « ${query} ». Lots en stock :\n${lotList(inStock, stock) || "(aucun)"}`);
    }),
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Entrer ou sortir du stock",
      description: `Enregistre un mouvement de stock sur un lot : ${MANUAL_REASONS.map((r) => `${r.value} (${r.label}, ${r.type === "in" ? "entrée" : "sortie"})`).join(", ")}. La quantité est un nombre de bouteilles positif, le sens vient de la raison. Les ventes ne passent pas par ici : leur stock sort quand elles sont payées.`,
      inputSchema: z.object({
        lot_id: z.guid().describe("lot_id donné par find_products."),
        reason: z.enum(MANUAL_REASONS.map((r) => r.value)),
        quantity: z.number().int().positive().describe("Nombre de bouteilles (ou de contenants)."),
        date: isoDate,
        note: z.string().optional().describe("Précision libre (« dégustation chez Marc »)."),
        confirm_repeat: confirmRepeat,
      }),
      annotations: { destructiveHint: false },
    },
    safe(async ({ lot_id, reason, quantity, date, note, confirm_repeat }) => {
      const delta = signedQuantity(reason, quantity);
      const [[lot], before, day, recent] = await Promise.all([
        fetchLots(db, [lot_id]),
        fetchStockMap([lot_id], db),
        date ?? today(db),
        confirm_repeat
          ? null
          : db.from("stock_move").select("id").match({ lot_id, reason, quantity: delta }).gte("created_at", sinceRepeatWindow()).limit(1),
      ]);
      if (!lot) return failure("Lot introuvable : cherche-le d'abord avec find_products.");
      if (recent?.error) return failure(recent.error.message);
      if (recent?.data?.length) {
        return text(
          `Pas enregistré : le même mouvement (${stockReasonLabel(reason)}, ${bottlesLabel(quantity)}, ${lotLabel(lot)}) a été saisi il y a moins de ${REPEAT_MINUTES} min (movement_id: ${recent.data[0].id}). Stock : ${before.get(lot_id) ?? 0}. S'il s'agit bien d'un second mouvement, rappelle avec confirm_repeat: true.`,
        );
      }
      const { data: move, error } = await db
        .from("stock_move")
        .insert({ lot_id, reason, quantity: delta, date: day, note: clean(note) })
        .select("id, date")
        .single();
      if (error) return failure(error.message);
      const stockBefore = before.get(lot_id) ?? 0;
      const stockAfter = stockBefore + delta;
      return text(
        [
          `Enregistré : ${delta > 0 ? "+" : "−"}${bottlesLabel(Math.abs(delta))}, ${lotLabel(lot)} (${stockReasonLabel(reason)}, ${formatDate(move.date)}).`,
          `Stock : ${stockBefore} → ${stockAfter}.${stockAfter < 0 ? " Attention : stock négatif, vérifier le lot ou un mouvement oublié." : ""}`,
          `movement_id: ${move.id} (annulable ${UNDO_HOURS} h avec undo_stock_movement).`,
        ].join("\n"),
      );
    }),
  );

  server.registerTool(
    "undo_stock_movement",
    {
      title: "Annuler un mouvement de stock",
      description: `Supprime un mouvement saisi par erreur, dans les ${UNDO_HOURS} h qui suivent sa saisie. Pas les sorties de vente : on change alors le statut de la vente dans la gestion.`,
      inputSchema: z.object({ movement_id: z.guid().describe("movement_id donné par record_stock_movement.") }),
      annotations: { destructiveHint: true },
    },
    safe(async ({ movement_id }) => {
      const { data: move, error } = await db.from("stock_move").select("*").eq("id", movement_id).maybeSingle();
      if (error) return failure(error.message);
      if (!move) return failure("Mouvement introuvable (déjà annulé ?).");
      if (move.reason === "sale_out") return failure("Sortie liée à une vente : change le statut de la vente dans la gestion.");
      if (Date.now() - new Date(move.created_at).getTime() > UNDO_HOURS * 3600_000) {
        return failure(`Mouvement saisi il y a plus de ${UNDO_HOURS} h : à corriger depuis la fiche de stock du lot dans la gestion.`);
      }
      const { error: deleteError } = await db.from("stock_move").delete().eq("id", movement_id);
      if (deleteError) return failure(deleteError.message);
      const [[lot], stock] = await Promise.all([fetchLots(db, [move.lot_id]), fetchStockMap([move.lot_id], db)]);
      return text(
        `Annulé : ${stockReasonLabel(move.reason)} de ${bottlesLabel(Math.abs(move.quantity))}, ${lot ? lotLabel(lot) : "lot"}. Stock : ${stock.get(move.lot_id) ?? 0}.`,
      );
    }),
  );

  server.registerTool(
    "find_customers",
    {
      title: "Chercher un client",
      description:
        "Cherche les clients par nom, prénom, société, email, téléphone ou ville. Donne leur customer_id. Plusieurs résultats proches : demande lequel.",
      inputSchema: z.object({ query: z.string().describe("Nom, société, email, téléphone ou ville.") }),
      annotations: { readOnlyHint: true },
    },
    safe(async ({ query }) => {
      const customers = await fetchCustomerRows(db);
      /* Un numéro dicté arrive en morceaux (« 0470 12 34 56 ») : comparé entier, chiffres seuls. */
      const phone = /\p{L}/u.test(query) ? "" : phoneKey(query);
      const found =
        phone.length >= 6
          ? customers.filter((c) => phoneKey(c.phone_number).endsWith(phone))
          : fuzzySearch(customers, query, (c) =>
              [c.first_name, c.last_name, c.company_name, c.email, phoneKey(c.phone_number), c.city].filter(Boolean).join(" "),
            );
      const { items, heading } = shown(found, 10, "client(s)");
      return text(
        found.length
          ? `${heading} pour « ${query} » :\n${customerList(items)}`
          : `Aucun client ne ressemble à « ${query} ». Pour le créer : create_customer.`,
      );
    }),
  );

  server.registerTool(
    "create_customer",
    {
      title: "Créer un client",
      description:
        "Crée une fiche client. Refuse si un client a déjà le même email, le même téléphone ou le même nom, et les liste : demande alors s'il s'agit de lui, et ne repasse create_anyway à true que si l'admin confirme que c'est une autre personne.",
      inputSchema: z.object({
        /* Prénom et nom obligatoires, comme dans la gestion (factures, doublons par nom). */
        first_name: z.string().trim().min(1),
        last_name: z.string().trim().min(1).describe("Nom de famille : le demander s'il n'a pas été dit."),
        email: z.email().optional(),
        phone: z.string().optional(),
        company_name: z.string().optional(),
        address_line_1: z.string().optional(),
        zip_code: z.string().optional(),
        city: z.string().optional(),
        create_anyway: z.boolean().optional().describe("true seulement si l'admin confirme que ce n'est pas un client déjà listé."),
      }),
      annotations: { destructiveHint: false },
    },
    safe(async ({ create_anyway, ...input }) => {
      const customer = {
        first_name: input.first_name.trim(),
        last_name: input.last_name.trim(),
        email: clean(input.email)?.toLowerCase() ?? null,
        phone_number: clean(input.phone),
        company_name: clean(input.company_name),
        address_line_1: clean(input.address_line_1),
        zip_code: clean(input.zip_code),
        city: clean(input.city),
      };
      if (!create_anyway) {
        const phone = phoneKey(customer.phone_number);
        const lookups = [
          db.from("customer").select(CUSTOMER_SELECT).ilike("last_name", lastNameLike(customer)),
          ...(customer.email ? [db.from("customer").select(CUSTOMER_SELECT).ilike("email", escapeLike(customer.email))] : []),
        ];
        /* Même numéro écrit autrement (« 0470/12.34.56 », « +32 470… ») : comparé chiffres seuls. */
        const [results, withPhone] = await Promise.all([Promise.all(lookups), phone ? fetchCustomerRows(db, true) : []]);
        const failed = results.find((r) => r.error);
        if (failed?.error) return failure(failed.error.message);
        const [byName, byEmail = []] = results.map((r) => r.data ?? []);
        const byPhone = withPhone.filter((c) => phoneKey(c.phone_number) === phone);
        const matches = new Map<string, CustomerRow>();
        for (const c of [...namesakes({ id: "", ...customer }, byName), ...byEmail, ...byPhone]) matches.set(c.id, c);
        if (matches.size) {
          return text(
            `Pas créé : ${matches.size > 1 ? "ces clients ressemblent" : "ce client ressemble"} à ${customerDisplayLabel(customer)} :\n${customerList([...matches.values()])}\nDemande si c'est l'un d'eux ; sinon rappelle create_customer avec create_anyway: true.`,
          );
        }
      }
      const { data, error } = await db.from("customer").insert(customer).select(CUSTOMER_SELECT).single();
      if (error) return failure(error.message);
      return text(`Client créé : ${describeCustomer(data)}`);
    }),
  );

  server.registerTool(
    "create_sale",
    {
      title: "Créer une vente",
      description:
        "Crée une vente « En attente » pour un client, au prix catalogue sauf prix précisé, dans la limite du stock de chaque lot. Le stock sort et la facture est numérotée quand la vente passe à « Payée », dans la gestion.",
      inputSchema: z.object({
        customer_id: z.guid().describe("customer_id donné par find_customers ou create_customer."),
        items: z
          .array(
            z.object({
              lot_id: z.guid().describe("lot_id donné par find_products."),
              quantity: z.number().int().positive(),
              unit_price: z.number().nonnegative().optional().describe("Prix unitaire en euros, si autre que le prix catalogue."),
            }),
          )
          .min(1),
        date: isoDate,
        payment_method: z
          .enum(PAYMENT_METHOD_OPTIONS.map((p) => p.value))
          .optional()
          .describe(PAYMENT_METHOD_OPTIONS.map((p) => `${p.value} : ${p.label}`).join(", ")),
        note: z.string().optional(),
        confirm_repeat: confirmRepeat,
      }),
      annotations: { destructiveHint: false },
    },
    safe(async ({ customer_id, items, date, payment_method, note, confirm_repeat }) => {
      const lotIds = [...new Set(items.map((i) => i.lot_id))];
      const [{ data: customer, error: customerError }, lots, stock, day] = await Promise.all([
        db.from("customer").select(CUSTOMER_SELECT).eq("id", customer_id).maybeSingle(),
        fetchLots(db, lotIds),
        fetchStockMap(lotIds, db),
        date ?? today(db),
      ]);
      if (customerError) return failure(customerError.message);
      if (!customer) return failure("Client introuvable : cherche-le avec find_customers.");
      const byId = new Map(lots.map((l) => [l.id, l]));
      const missing = lotIds.filter((id) => !byId.has(id));
      if (missing.length) return failure(`Lot(s) introuvable(s) : ${missing.join(", ")}. Cherche-les avec find_products.`);

      const lines = items.map((i) => {
        const lot = byId.get(i.lot_id)!;
        return { lot, lot_id: i.lot_id, quantity: i.quantity, price: i.unit_price ?? lot.price };
      });
      const noPrice = lines.filter((l) => l.price == null);
      if (noPrice.length) {
        return failure(`Pas de prix catalogue pour ${noPrice.map((l) => lotLabel(l.lot)).join(", ")} : demande le prix (unit_price).`);
      }
      /* Même règle que la page Ventes : pas plus de bouteilles par lot que le stock disponible. */
      const short = [...quantitiesByLot(lines)].filter(([id, qty]) => qty > (stock.get(id) ?? 0));
      if (short.length) {
        return failure(
          `Stock insuffisant, vente non créée : ${short.map(([id, qty]) => `${qty} demandé(s) pour ${stock.get(id) ?? 0} en stock (${lotLabel(byId.get(id))})`).join(" ; ")}.`,
        );
      }
      const total = itemsSubtotal(lines);
      if (!confirm_repeat) {
        const { data: recent, error: recentError } = await db
          .from("sale")
          .select("id")
          .match({ customer_id, total_price: total })
          .gte("created_at", sinceRepeatWindow())
          .limit(1);
        if (recentError) return failure(recentError.message);
        if (recent.length) {
          return text(
            `Pas créée : une vente de ${formatEUR(total)} pour ${customerDisplayLabel(customer)} a été créée il y a moins de ${REPEAT_MINUTES} min (sale_id: ${recent[0].id}). S'il s'agit bien d'une seconde vente, rappelle avec confirm_repeat: true.`,
          );
        }
      }
      const { data: saleId, error } = await db.rpc("save_sale", {
        p_sale_id: NEW_ROW,
        p_sale: { date: day, customer_id, total_price: total, note: clean(note), payment_method: payment_method ?? null },
        p_items: lines.map(({ lot_id, quantity, price }) => ({ lot_id, quantity, price })),
      });
      if (error || !saleId) return failure(error?.message || "Vente non créée");

      return text(
        [
          `Vente créée (en attente) pour ${customerDisplayLabel(customer)} :`,
          ...lines.map((l) => `- ${l.quantity} × ${lotLabel(l.lot)} à ${formatEUR(l.price)}`),
          `Total : ${formatEUR(total)}${payment_method ? ` · ${paymentMethodLabel(payment_method)}` : ""}.`,
          `À passer en « Payée » dans la gestion (${origin}/manage/sales) : le stock sortira et la facture sera numérotée. sale_id: ${saleId}`,
        ].join("\n"),
      );
    }),
  );

  return server;
}
