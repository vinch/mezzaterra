import { browser } from "$app/env";
import { updated } from "$app/state";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { timeoutSignal } from "./async";
import { escapeLike, fetchAllRows, supabase } from "./supabase";
import { readLocal, writeLocal } from "./storage";

/**
 * Mode dégustation live.
 * - La position du produit servi est poussée par l'admin via Realtime Broadcast
 *   et persistée dans `tasting.live_position` pour les retardataires.
 * - Les notes et le panier des invités vivent d'abord dans le localStorage (ça marche hors-ligne),
 *   puis sont envoyés en base quand c’est possible.
 * - Sur chaque produit, l'invité met seulement de côté ses favoris (localStorage). Les quantités se
 *   choisissent dans le récap : ce panier est une pré-commande (live_preorder), enregistrée sans rien
 *   demander ; confirmée depuis le récap, elle devient une demande « J'en veux » (wish_request).
 */

export type GuestProfile = { firstName: string; lastName: string; email: string; phone: string };
export type LocalRating = { rating: number | null; comment: string; updatedAt: string };


const GUEST_ID_KEY = "mz-guest-id";
const PRESENCE_ID_KEY = "mz-presence-id";
const PROFILE_KEY = "mz-guest-profile";

function uuid(): string {
  if (browser && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/* Gardé en mémoire : sans localStorage, le même téléphone garde le même id jusqu'au rechargement. */
let guestId: string | null = null;

export function getGuestId(): string {
  if (!browser) return uuid();
  guestId ??= readLocal<string | null>(GUEST_ID_KEY, null);
  if (!guestId) {
    guestId = uuid();
    writeLocal(GUEST_ID_KEY, guestId);
  }
  return guestId;
}

/* Identifiant de présence du téléphone (Realtime) : stable, pour qu'un invité ouvert dans deux onglets
   compte une fois, mais distinct de l'identifiant d'invité, que la présence rendrait public. */
let presenceId: string | null = null;

function getPresenceId(): string {
  if (!browser) return uuid();
  presenceId ??= readLocal<string | null>(PRESENCE_ID_KEY, null);
  if (!presenceId) {
    presenceId = uuid();
    writeLocal(PRESENCE_ID_KEY, presenceId);
  }
  return presenceId;
}

/**
 * Un envoi a échoué : si une nouvelle version du site est en ligne, la page se recharge pour la prendre
 * (le panier et les notes sont dans le localStorage). Sinon, rien : c'est le réseau.
 */
async function reloadIfOutdated() {
  try {
    if (!browser || !(await updated.check())) return;
    /* `check` répond sans réseau quand la nouvelle version est déjà connue : hors ligne, recharger ferait
       perdre la page. */
    const res = await fetch("/_app/version.json", { cache: "no-store" });
    if (res.ok) location.reload();
  } catch {
    /* Hors ligne : on réessaiera. */
  }
}

export function getProfile(): GuestProfile {
  return readLocal<GuestProfile>(PROFILE_KEY, { firstName: "", lastName: "", email: "", phone: "" });
}

/** « Prénom Nom », tel que l'invité l'a saisi. */
export function guestName(p: GuestProfile): string {
  return [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
}

export function saveProfile(p: GuestProfile) {
  writeLocal(PROFILE_KEY, p);
}

/** Valeur rangée par dégustation dans le localStorage, sous la clé `${prefix}:${tastingId}`. */
function perTasting<T>(prefix: string, parse: (stored: any) => T) {
  return {
    get: (tastingId: string): T => parse(readLocal(`${prefix}:${tastingId}`, null)),
    save: (tastingId: string, value: T) => writeLocal(`${prefix}:${tastingId}`, value),
  };
}

export const localRatings = perTasting<Record<string, LocalRating>>("mz-ratings", (v) => v ?? {});
/** Dernier produit servi vu sur ce téléphone : un rechargement ne perd pas la progression. */
export const localServed = perTasting<number>("mz-served", (v) => Number(v) || 0);
export const localCart = perTasting<Record<string, number>>("mz-cart", (v) => v ?? {});
/** Bouteilles déjà commandées (confirmées) depuis ce téléphone : le récap le rappelle. */
export const localOrdered = perTasting<number>("mz-ordered", (v) => Number(v) || 0);
/** Lots mis en favori sur ce téléphone (clé : identifiant du lot). */
export const localFavorites = perTasting<Record<string, true>>("mz-favorites", (v) => v ?? {});
/** Panier changé mais pas encore en base (hors ligne, page quittée) : renvoyé à la prochaine occasion. */
const preorderDirty = perTasting<boolean>("mz-preorder-dirty", (v) => v === true);
/**
 * Clé de la confirmation en cours : reprise tant que la confirmation n'a pas abouti (réponse perdue,
 * nouvel essai), même si le panier change entre-temps. Si la première est arrivée quand même, la
 * suivante la remplace au lieu de créer une seconde demande.
 */
const confirmKey = perTasting<string | null>("mz-confirm-key", (v) => (typeof v === "string" ? v : null));

/** Notes changées mais pas encore en base (clé : identifiant du lot) : renvoyées comme le panier. */
const feedbackDirty = perTasting<Record<string, true>>("mz-ratings-dirty", (v) => v ?? {});

/** Position valide dans un déroulé de `count` produits (0 si vide). */
export function clampPosition(p: number, count: number): number {
  return Math.max(0, Math.min(Math.max(0, count - 1), Math.round(p)));
}

/** Coupure que rien ne signale (wifi saturé) : nouvel essai tant que la page est ouverte. */
const RETRY_MS = 20_000;

/**
 * Envoie une note en base (insert-only ; la plus récente fait foi). « refused » : la base n'en voudra
 * jamais (soirée passée, produit retiré du déroulé) ; « failed » : à renvoyer.
 */
async function pushFeedback(opts: {
  tastingId: string;
  lotId: string;
  rating: number | null;
  comment: string;
  profile: GuestProfile;
}): Promise<"saved" | "refused" | "failed"> {
  try {
    const name = guestName(opts.profile);
    const { error } = await supabase.from("tasting_feedback").insert({
      tasting_id: opts.tastingId,
      lot_id: opts.lotId,
      guest_id: getGuestId(),
      guest_name: name || null,
      guest_email: opts.profile.email.trim().toLowerCase() || null,
      rating: opts.rating,
      comment: opts.comment.trim().slice(0, 1000) || null,
    }).abortSignal(timeoutSignal(15_000));
    if (!error) return "saved";
    /* Codes Postgres : valeur ou référence invalide (22, 23), refus de la policy (42501). */
    if (/^(22|23|42501)/.test(error.code ?? "")) return "refused";
    void reloadIfOutdated();
    return "failed";
  } catch {
    return "failed";
  }
}

/**
 * Envoi des notes d'un téléphone. Une note changée est marquée « pas en base » dans le localStorage et
 * renvoyée jusqu'à ce qu'elle y soit : au retour du réseau, à la note suivante, à la réouverture.
 * Un envoi à la fois, note lue au moment de l'envoi : une ancienne note n'arrive jamais après la nouvelle.
 */
export function createFeedbackSync(
  tastingId: string,
  snapshot: (lotId: string) => { rating: number | null; comment: string; profile: GuestProfile } | null,
  onSaved: () => void,
) {
  const dirty: Record<string, true> = feedbackDirty.get(tastingId);
  /** Nombre de changements par lot : une note changée pendant son envoi repart. */
  const changes: Record<string, number> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sending = false;
  let closed = false;

  function plan(delay: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void send(), delay);
  }

  async function send() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (sending) return;
    sending = true;
    let lotId: string | undefined;
    while ((lotId = Object.keys(dirty)[0])) {
      const at = changes[lotId];
      const note = snapshot(lotId);
      const result = note ? await pushFeedback({ tastingId, lotId, ...note }) : "refused";
      if (result === "failed") {
        if (!timer && !closed) plan(RETRY_MS);
        break;
      }
      if (at === changes[lotId]) {
        delete dirty[lotId];
        feedbackDirty.save(tastingId, dirty);
      }
      if (result === "saved") onSaved();
    }
    sending = false;
  }

  return {
    /** La note de ce lot a changé : envoyée dans `delay` ms, avec les autres en attente. */
    changed(lotId: string, delay = 0) {
      changes[lotId] = (changes[lotId] ?? 0) + 1;
      if (!dirty[lotId]) {
        dirty[lotId] = true;
        feedbackDirty.save(tastingId, dirty);
      }
      plan(delay);
    },
    /** Réseau revenu ou page rouverte : ce qui attend part maintenant. */
    resume() {
      void send();
    },
    /** En quittant la page : un dernier envoi. Ce qui échoue repartira à la réouverture. */
    close() {
      closed = true;
      void send();
    },
  };
}

export type FeedbackRow = {
  id: string;
  tasting_id: string;
  guest_id: string;
  guest_name: string | null;
  lot_id: string;
  rating: number | null;
  comment: string | null;
  created_at: string;
};

/**
 * Notes à jour d'une dégustation (une par invité et par lot) ou d'un client, d'après son email
 * (une par dégustation et par lot). tasting_feedback ne reçoit que des insertions : la plus
 * récente fait foi. Paginé (au-delà de 1000 lignes, les plus récentes manqueraient) ; lève une
 * erreur si le relevé échoue.
 */
export async function fetchLatestFeedback(filter: { tastingId: string } | { guestEmail: string }): Promise<FeedbackRow[]> {
  const byTasting = "tastingId" in filter;
  const rows = await fetchAllRows<FeedbackRow>((from, to) => {
    const query = supabase
      .from("tasting_feedback")
      .select("id, tasting_id, guest_id, guest_name, lot_id, rating, comment, created_at");
    return (byTasting ? query.eq("tasting_id", filter.tastingId) : query.ilike("guest_email", escapeLike(filter.guestEmail)))
      .order("created_at", { ascending: true })
      .order("id")
      .range(from, to);
  });
  const latest = new Map<string, FeedbackRow>();
  for (const f of rows) latest.set(`${byTasting ? f.guest_id : f.tasting_id}:${f.lot_id}`, f);
  return [...latest.values()];
}

/**
 * Enregistre la pré-commande du téléphone (panier vide : supprimée), ou la confirme.
 * Faux en cas d'échec : le panier reste sur le téléphone.
 */
async function savePreorder(opts: {
  tastingId: string;
  cart: Record<string, number>;
  profile: GuestProfile;
  confirm?: boolean;
  requestKey?: string;
}): Promise<boolean> {
  try {
    const { error } = await supabase.rpc("save_live_preorder", {
      p_tasting_id: opts.tastingId,
      p_guest_id: getGuestId(),
      p_items: Object.entries(opts.cart).map(([lot_id, quantity]) => ({ lot_id, quantity })),
      p_first_name: opts.profile.firstName,
      p_last_name: opts.profile.lastName,
      p_email: opts.profile.email,
      p_phone: opts.profile.phone,
      p_confirm: opts.confirm ?? false,
      p_request_key: opts.requestKey,
    }).abortSignal(timeoutSignal(15_000));
    if (error) void reloadIfOutdated();
    return !error;
  } catch {
    return false;
  }
}

/**
 * Envoi de la pré-commande d'un téléphone : enregistrée 700 ms après le dernier changement,
 * renvoyée tant qu'elle n'est pas en base (marque « non enregistré » dans le localStorage).
 * `snapshot` est lu au moment de l'envoi : c'est le panier du moment qui part.
 */
export function createPreorderSync(
  tastingId: string,
  snapshot: () => { cart: Record<string, number>; profile: GuestProfile },
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  /* Un envoi à la fois : une pré-commande en retard ne doit pas revenir après la confirmation. */
  let queue: Promise<unknown> = Promise.resolve();
  /** Numéro du dernier changement : seul son envoi réussi marque le panier comme enregistré. */
  let version = 0;
  let closed = false;
  /** Clé de confirmation du panier (aussi en mémoire : sans localStorage, elle survit aux nouveaux essais). */
  let key: string | null = confirmKey.get(tastingId);

  /** Envoie le panier tel qu'il est au moment de l'envoi, après les envois précédents. */
  function push(confirm = false): Promise<boolean> {
    if (timer) clearTimeout(timer);
    timer = null;
    if (confirm && !key) {
      key = uuid();
      confirmKey.save(tastingId, key);
    }
    /* Envoyée aussi sans confirmer : si la confirmation est déjà en base, pas de brouillon recréé. */
    const requestKey = key ?? undefined;
    const run = queue.then(() => savePreorder({ tastingId, ...snapshot(), confirm, requestKey }));
    queue = run;
    return run;
  }

  /** Enregistrement différé du panier, tel qu'il sera au moment de l'envoi. */
  function save(delay = 700) {
    const v = ++version;
    preorderDirty.save(tastingId, true);
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const ok = await push();
      if (v !== version) return;
      if (ok) preorderDirty.save(tastingId, false);
      else if (!closed) save(RETRY_MS);
    }, delay);
  }

  return {
    /** Le panier ou les coordonnées ont changé : enregistrés sous peu. */
    schedule: () => save(),
    /** Changement pas encore enregistré (hors ligne, page quittée) : on le renvoie. */
    resume() {
      if (preorderDirty.get(tastingId)) save();
    },
    /** Confirme la pré-commande. En échec, elle reste sur le téléphone et sera renvoyée. */
    async confirm(): Promise<boolean> {
      if (!(await push(true))) {
        save();
        return false;
      }
      version++;
      preorderDirty.save(tastingId, false);
      key = null;
      confirmKey.save(tastingId, null);
      return true;
    },
    /** En quittant la page : un changement de moins de 700 ms est envoyé quand même. */
    flush() {
      closed = true;
      if (timer) void push();
    },
  };
}

type LiveEvents = {
  /** `lotId` : produit servi (absent si l'animateur a une ancienne version de la page). */
  onPosition?: (position: number, lotId: string | null) => void;
  onSyncRequest?: () => void;
  onStatus?: (connected: boolean) => void;
};

function liveChannelName(tastingId: string): string {
  return `tasting-live-${tastingId}`;
}

export function joinLiveChannel(
  tastingId: string,
  events: LiveEvents & { onGuestCount?: (n: number) => void },
  role: "guest" | "host" = "guest",
): RealtimeChannel {
  const channel = supabase.channel(liveChannelName(tastingId), {
    config: {
      broadcast: { self: false },
      /* Jamais l'identifiant de l'invité : la présence est lisible par tous ceux qui suivent la soirée, et
         cet identifiant suffit à modifier sa pré-commande. Seul le nombre d'invités sert. */
      presence: { key: role === "guest" ? getPresenceId() : `host-${uuid()}` },
    },
  });

  channel
    .on("broadcast", { event: "position" }, ({ payload }) => {
      const p = Number(payload?.position);
      if (Number.isFinite(p)) events.onPosition?.(p, typeof payload?.lot_id === "string" ? payload.lot_id : null);
    })
    .on("broadcast", { event: "sync-request" }, () => events.onSyncRequest?.())
    .on("presence", { event: "sync" }, () => {
      const state = channel.presenceState<{ role?: string }>();
      const guests = Object.values(state).filter((metas) => metas.some((m) => m.role === "guest"));
      events.onGuestCount?.(guests.length);
    })
    .subscribe((status) => {
      const ok = status === "SUBSCRIBED";
      events.onStatus?.(ok);
      if (ok) void channel.track({ role });
    });

  return channel;
}

/** `lotId` accompagne la position : un téléphone dont le déroulé n'est plus à jour s'en rend compte. */
export function broadcastPosition(channel: RealtimeChannel, position: number, lotId: string) {
  return channel.send({ type: "broadcast", event: "position", payload: { position, lot_id: lotId } });
}

export function requestSync(channel: RealtimeChannel) {
  return channel.send({ type: "broadcast", event: "sync-request", payload: {} });
}

/**
 * Position de la soirée côté animateur, quand Piloter est ouvert sur plusieurs appareils : la base fait foi,
 * mais seul un changement venu d'ailleurs déplace celui-ci. Une valeur que cet appareil a pu écrire
 * lui-même (dernière enregistrée, ou tentée sans réponse) ne le fait jamais reculer : il la corrige.
 * On compare les produits, pas les rangs : le déroulé peut changer pendant la soirée.
 */
export function createHostPosition(
  tastingId: string,
  view: {
    lotIds: () => string[];
    position: () => number;
    /** Déroulé à jour ; null si la lecture échoue. */
    loadLots: () => Promise<{ id: string }[] | null>;
    show: (position: number, lots: { id: string }[] | null) => void;
  },
) {
  /** Produits que la base peut porter du fait de cet appareil. */
  let known = new Set<string>();
  /** Change à chaque enregistrement : une lecture commencée avant n'est plus bonne. */
  let saves = 0;
  /** Lectures numérotées : une réponse en retard sur une lecture plus récente ne compte plus. */
  let reads = 0;
  let lastRead = 0;
  let writing = false;

  const programme = (row: { tasting_lot: { lot_id: string; order: number }[] }) =>
    [...row.tasting_lot].sort((a, b) => a.order - b.order).map((l) => l.lot_id);

  /** Écrit le rang, et rend le produit qui s'y trouve en base ; null si l'écriture n'a pas abouti. */
  async function write(position: number): Promise<string | null> {
    try {
      /* `select` : une session expirée ne modifie aucune ligne, sans erreur. */
      const { data, error } = await supabase
        .from("tasting")
        .update({ live_position: position })
        .eq("id", tastingId)
        .select("tasting_lot ( lot_id, order )")
        .abortSignal(timeoutSignal(10_000));
      if (error) console.warn("live_position non enregistrée :", error.message);
      return data?.length ? (programme(data[0])[position] ?? null) : null;
    } catch {
      return null;
    }
  }

  /** Enregistre la position affichée ; une écriture à la fois, la dernière position gagne. Vrai si c'est fait. */
  async function save(): Promise<boolean> {
    saves++;
    if (writing) return false;
    writing = true;
    let position: number;
    let saved: boolean;
    do {
      position = view.position();
      const lotId = view.lotIds()[position];
      known.add(lotId);
      const written = await write(position);
      saved = written === lotId;
      if (saved) known = new Set([lotId]);
      /* Déroulé changé entre-temps : ce rang est un autre produit, `check` corrigera. */
      else if (written) known.add(written);
    } while (position !== view.position());
    writing = false;
    return saved;
  }

  return {
    save,
    /** Départ : la position affichée est celle de la base. */
    start() {
      known = new Set([view.lotIds()[view.position()]]);
    },
    /**
     * Relit la base et suit l'autre animateur s'il a avancé. Vrai si la base porte bien le produit affiché
     * ici. Une lecture ratée ne change rien.
     */
    async check(): Promise<boolean> {
      if (writing) return false;
      const at = saves;
      const read = ++reads;
      const stale = () => at !== saves || read < lastRead;
      try {
        const { data } = await supabase
          .from("tasting")
          .select("live_position, tasting_lot ( lot_id, order )")
          .eq("id", tastingId)
          .abortSignal(timeoutSignal(4000))
          .maybeSingle();
        const ids = data ? programme(data) : [];
        if (!data || !ids.length || stale()) return false;
        lastRead = read;

        let lots: { id: string }[] | null = null;
        if (ids.join() !== view.lotIds().join()) {
          lots = await view.loadLots();
          if (lots?.map((l) => l.id).join() !== ids.join() || stale()) return false;
        }

        const mine = view.lotIds()[view.position()];
        const stored = ids[clampPosition(data.live_position ?? 0, ids.length)];
        const keep = known.has(stored) && ids.includes(mine);
        view.show(ids.indexOf(keep ? mine : stored), lots);
        if (keep && mine !== stored) void save();
        else known = new Set([stored]);
        return !keep || mine === stored;
      } catch {
        return false;
      }
    },
  };
}
