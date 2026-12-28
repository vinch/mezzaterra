<script lang="ts">
  import { preventDefault } from "#lib/ui/events.ts";
  import { onDestroy, onMount } from "svelte";
  import { fade, fly } from "svelte/transition";
  import type { RealtimeChannel } from "@supabase/supabase-js";
  import { supabase } from "#lib/supabase.ts";
  import ProductBottle from "#lib/components/site/ProductBottle.svelte";
  import GlassProgress from "#lib/components/site/GlassProgress.svelte";
  import StarRating from "#lib/components/site/StarRating.svelte";
  import CaveSheet from "#lib/components/site/CaveSheet.svelte";
  import QtyStepper from "#lib/components/site/QtyStepper.svelte";
  import FavoriteToggle from "#lib/components/site/FavoriteToggle.svelte";
  import { fetchTastingLots, tastingTitle } from "#lib/publicData.ts";
  import { daysUntil, formatDateLong, productsRevealed } from "#lib/dates.ts";
  import {
    varietiesText,
    styleLabel,
    withVolume,
    lotNotes,
    productPairings,
    productStyle,
    productSubtitle,
    productTitle,
  } from "#lib/products.ts";
  import { kindInfo } from "#lib/productKinds.ts";
  import { formatEUR } from "#lib/format.ts";
  import { isValidEmail } from "#lib/contact.ts";
  import {
    clampPosition,
    createFeedbackSync,
    createPreorderSync,
    getGuestId,
    getProfile,
    guestName,
    joinLiveChannel,
    localCart,
    localFavorites,
    localOrdered,
    localRatings,
    localServed,
    requestSync,
    saveProfile,
    type GuestProfile,
    type LocalRating,
  } from "#lib/live.ts";
  import { deletePhoto, exportPhoto, loadPhotos, savePhoto, shrinkPhoto } from "#lib/livePhotos.ts";
  import { IconCamera, IconShare } from "#lib/ui/icons.ts";

  let { data } = $props();

  let tasting = $derived(data.tasting as any);
  /* Relu si le déroulé change pendant la soirée (cf. followHost). */
  let lots = $derived(data.lots as any[]);
  let total = $derived(lots.length);

  /* ——— Position ——— */
  let index = $state(0);
  let hostPosition = $state<number | null>(null);
  /** Dernier produit servi par l'animateur : les invités ne voient rien au-delà. */
  let maxServed = $state(0);
  let follow = $state(true);
  let direction = $state(1);
  let connected = $state(false);
  let channel: RealtimeChannel | null = null;
  /** Dernier message de l'animateur : un plus ancien, encore en attente du déroulé, est abandonné. */
  let hostMessage = 0;

  /* ——— État invité ——— */
  let profile = $state<GuestProfile>({ firstName: "", lastName: "", email: "", phone: "" });
  let ratings = $state<Record<string, LocalRating>>({});
  let cart = $state<Record<string, number>>({});
  let favorites = $state<Record<string, true>>({});
  let ordered = $state(0);
  /** Favoris figés à l'ouverture du récap : un cœur touché dans la feuille ne déplace pas sa ligne. */
  let recapFavorites = $state<Record<string, true>>({});
  let showWelcome = $state(false);
  let showNotes = $state(false);
  let showRecap = $state(false);
  /** Notes envoyées en base, renvoyées tant qu'elles n'y sont pas. */
  let feedback: ReturnType<typeof createFeedbackSync> | null = null;
  let savedFlash = $state(false);

  /* ——— Pré-commande (le panier du récap, enregistré en base à chaque changement) ——— */
  let preorder: ReturnType<typeof createPreorderSync> | null = null;
  let editingContact = $state(false);
  let sending = $state(false);
  let sendResult = $state<"ok" | "offline" | null>(null);
  let sendError = $state("");

  /* ——— Photos de l'invité (une par produit, gardées sur le téléphone) ——— */
  /** `saved` faux : le navigateur n'a pas pu la ranger, elle disparaîtra en quittant la page. */
  let photos = $state.raw<Record<string, { blob: Blob; url: string; saved: boolean }>>({});
  let photoInput = $state<HTMLInputElement>();
  /** Produit de la photo en cours : fixé à l'ouverture de l'appareil, la page a pu bouger depuis. */
  let photoLot: string | null = null;
  let viewedLot = $state<any>(null);
  let showPhoto = $state(false);
  let confirmDelete = $state(false);
  /** Produit dont la dernière photo n'a pas pu être lue. */
  let photoError = $state<string | null>(null);
  let destroyed = false;

  onMount(() => {
    if (!tasting) return;
    profile = getProfile();
    ratings = localRatings.get(tasting.id);
    cart = localCart.get(tasting.id);
    favorites = localFavorites.get(tasting.id);
    ordered = localOrdered.get(tasting.id);
    getGuestId();
    showWelcome = !profile.firstName;
    void loadPhotos(tasting.id).then((blobs) => {
      if (destroyed) return;
      /* Une photo prise pendant la lecture est plus récente que celle rangée : elle reste. */
      const stored = Object.entries(blobs).filter(([id]) => !photos[id]);
      photos = { ...Object.fromEntries(stored.map(([id, blob]) => [id, photoEntry(blob)])), ...photos };
    });
    preorder = createPreorderSync(tasting.id, () => ({ cart, profile }));
    feedback = createFeedbackSync(
      tasting.id,
      (lotId) => {
        const r = ratings[lotId];
        return r ? { rating: r.rating, comment: r.comment, profile } : null;
      },
      () => {
        savedFlash = true;
        setTimeout(() => (savedFlash = false), 1400);
      },
    );
    resumeSync();

    maxServed = localServed.get(tasting.id);
    /* Soirée terminée : tout est débloqué, plus de produit servi à suivre (live_position est périmée).
       Pas encore commencée : rien à suivre non plus. */
    if (finished || upcoming) return;
    if (typeof tasting.live_position === "number") {
      hostPosition = clamp(tasting.live_position);
      markServed(hostPosition);
      index = hostPosition;
    }

    channel = joinLiveChannel(tasting.id, {
      onPosition: (p, lotId) => void followHost(p, lotId),
      onStatus: (ok) => {
        connected = ok;
        if (ok && channel) void requestSync(channel);
        if (ok) resumeSync();
      },
    });
  });

  /** Panier et notes pas encore en base (réseau perdu, page fermée) : renvoyés. */
  function resumeSync() {
    preorder?.resume();
    feedback?.resume();
  }

  /**
   * L'animateur sert le produit `lotId`, au rang `p`. S'il n'est pas à ce rang ici, le déroulé a changé
   * depuis l'ouverture de la page : on le relit, pour ne pas faire noter un autre vin. Lecture ratée :
   * on suit le produit s'il est dans l'ancien déroulé, sinon on attend et on réessaie.
   */
  async function followHost(p: number, lotId: string | null) {
    const message = ++hostMessage;
    let next = clamp(p);
    if (lotId && lots[next]?.id !== lotId) {
      const fresh = await fetchTastingLots(tasting.id);
      if (destroyed || message !== hostMessage) return;
      if (fresh?.length) replaceLots(fresh);
      next = lots.findIndex((l) => l.id === lotId);
      if (next < 0) {
        if (!fresh) setTimeout(() => !destroyed && message === hostMessage && void followHost(p, lotId), 5000);
        return;
      }
    }
    hostPosition = next;
    markServed(next);
    if (follow) goTo(next, false);
  }

  /** Nouveau déroulé : chaque repère reste sur son produit ; s'il a été retiré, sur le précédent encore là. */
  function replaceLots(fresh: any[]) {
    const rank = (i: number): number => {
      const at = fresh.findIndex((l) => l.id === lots[i]?.id);
      return at < 0 && i > 0 ? rank(i - 1) : at;
    };
    const [shown, served, host] = [rank(index), rank(maxServed), hostPosition == null ? -1 : rank(hostPosition)];
    lots = fresh;
    index = Math.max(0, shown);
    maxServed = Math.max(0, served);
    localServed.save(tasting.id, maxServed);
    hostPosition = host < 0 ? null : host;
  }

  onDestroy(() => {
    destroyed = true;
    for (const p of Object.values(photos)) URL.revokeObjectURL(p.url);
    if (channel) void supabase.removeChannel(channel);
    /* Commentaire tapé il y a moins de 1,2 s : envoyé quand même en quittant la page. */
    feedback?.close();
    preorder?.flush();
  });

  function clamp(p: number): number {
    return clampPosition(p, total);
  }

  function markServed(p: number) {
    if (p <= maxServed) return;
    maxServed = p;
    localServed.save(tasting.id, p);
  }

  /* Avant la soirée : rien. Pendant : jusqu'au produit servi. Après : tout. */
  let upcoming = $derived(tasting ? daysUntil(tasting.date) > 0 : false);
  let finished = $derived(tasting ? productsRevealed(tasting.date) : false);
  let unlocked = $derived(finished ? Math.max(0, total - 1) : Math.min(maxServed, Math.max(0, total - 1)));

  function goTo(i: number, manual = true) {
    const next = Math.min(clamp(i), manual ? unlocked : clamp(i));
    if (next === index) return;
    direction = next > index ? 1 : -1;
    index = next;
    showNotes = false;
    if (manual) follow = hostPosition == null || next === hostPosition;
  }

  function backToHost() {
    if (hostPosition == null) return;
    follow = true;
    goTo(hostPosition, false);
  }

  let current = $derived(lots[index]);
  let style = $derived(productStyle(current?.product?.product_type));
  let currentRating = $derived(current ? ratings[current.id] : undefined);
  let isFavorite = $derived(!!current && !!favorites[current.id]);
  let kind = $derived(kindInfo(current?.product));
  let notes = $derived(lotNotes(current?.note, kind.key));
  let pairings = $derived(productPairings(current?.product));
  let cartLines = $derived(lots.filter((w) => (cart[w.id] ?? 0) > 0).map((w) => ({ lot: w, qty: cart[w.id] })));
  let cartCount = $derived(cartLines.reduce((s, l) => s + l.qty, 0));
  let cartTotal = $derived(cartLines.reduce((s, l) => s + l.qty * Number(l.lot.price ?? 0), 0));
  let ratedCount = $derived(lots.filter((w) => ratings[w.id]?.rating).length);
  let favoriteCount = $derived(lots.filter((w) => favorites[w.id]).length);
  /* Récap : les favoris d'abord, puis le reste de la soirée, chacun dans l'ordre du déroulé. */
  let recapGroups = $derived.by(() => {
    const favorite: { lot: any; i: number }[] = [];
    const other: { lot: any; i: number }[] = [];
    lots.forEach((lot, i) => (i <= unlocked && recapFavorites[lot.id] ? favorite : other).push({ lot, i }));
    return { favorite, other };
  });

  function persistRating(lot: any, patch: Partial<LocalRating>) {
    const prev = ratings[lot.id] ?? { rating: null, comment: "", updatedAt: "" };
    const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    ratings = { ...ratings, [lot.id]: next };
    localRatings.save(tasting.id, ratings);
  }

  /** null : l'invité retire sa note (la ligne envoyée sans étoiles fait foi). */
  function rate(n: number | null) {
    if (!current) return;
    persistRating(current, { rating: n });
    /* Cet envoi porte aussi le commentaire en attente. */
    feedback?.changed(current.id);
    if (navigator.vibrate) navigator.vibrate(12);
  }

  function onComment(e: Event) {
    if (!current) return;
    persistRating(current, { comment: (e.target as HTMLTextAreaElement).value });
    feedback?.changed(current.id, 1200);
  }

  function setFavorite(lotId: string, on: boolean) {
    const next = { ...favorites };
    if (on) next[lotId] = true;
    else delete next[lotId];
    favorites = next;
    localFavorites.save(tasting.id, favorites);
    if (on && navigator.vibrate) navigator.vibrate(12);
  }

  function setQty(lotId: string, qty: number) {
    const q = Math.max(0, Math.min(60, qty));
    const next = { ...cart };
    if (q === 0) delete next[lotId];
    else next[lotId] = q;
    cart = next;
    localCart.save(tasting.id, cart);
    preorder?.schedule();
  }

  /** Prénom, et un email valide ou à défaut un téléphone. */
  function hasContact(p: GuestProfile): boolean {
    const email = p.email.trim();
    return !!p.firstName.trim() && (email ? isValidEmail(email) : !!p.phone.trim());
  }

  function openRecap() {
    editingContact = !hasContact(profile);
    sendError = "";
    sendResult = null;
    recapFavorites = favorites;
    showRecap = true;
  }

  function saveWelcome() {
    saveProfile(profile);
    showWelcome = false;
    /* La pré-commande en cours prend le prénom : l'animateur sait à qui elle est. */
    if (cartCount > 0) preorder?.schedule();
  }

  async function confirmOrder() {
    sendError = "";
    if (!profile.firstName.trim()) sendError = "Merci d’indiquer votre prénom.";
    else if (profile.email.trim() && !isValidEmail(profile.email.trim())) sendError = "Cette adresse email ne semble pas valide.";
    else if (!hasContact(profile)) sendError = "Laissez-nous un email ou un téléphone pour vous recontacter.";
    if (sendError) {
      editingContact = true;
      return;
    }
    saveProfile(profile);
    sending = true;
    const ok = await preorder?.confirm();
    sending = false;
    if (!ok) {
      /* Réseau capricieux : la sélection reste sur le téléphone, et la pré-commande sera renvoyée. */
      sendResult = "offline";
      return;
    }
    sendResult = "ok";
    ordered += cartCount;
    localOrdered.save(tasting.id, ordered);
    cart = {};
    localCart.save(tasting.id, cart);
  }

  function takePhoto(lotId: string) {
    photoLot = lotId;
    /* « Supprimer… » armé sur l'ancienne photo ne doit pas viser la nouvelle. */
    confirmDelete = false;
    photoError = null;
    photoInput?.click();
  }

  async function onPhotoPicked(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    const lotId = photoLot;
    if (!file || !lotId) return;
    const blob = await shrinkPhoto(file);
    if (!blob) {
      if (!destroyed) photoError = lotId;
      return;
    }
    /* Rangée avant d'être affichée, pour savoir si elle survivra. Page quittée entre-temps : rangée
       quand même, mais plus affichée (l'URL ne serait jamais libérée). */
    const saved = await savePhoto(tasting.id, lotId, blob);
    if (!destroyed) setPhoto(lotId, blob, saved);
  }

  const photoEntry = (blob: Blob, saved = true) => ({ blob, url: URL.createObjectURL(blob), saved });

  function setPhoto(lotId: string, blob: Blob | null, saved = true) {
    const next = { ...photos };
    if (next[lotId]) URL.revokeObjectURL(next[lotId].url);
    if (blob) next[lotId] = photoEntry(blob, saved);
    else delete next[lotId];
    photos = next;
  }

  function openPhoto(lot: any) {
    viewedLot = lot;
    confirmDelete = false;
    showPhoto = true;
  }

  function removePhoto(lotId: string) {
    showPhoto = false;
    setPhoto(lotId, null);
    void deletePhoto(tasting.id, lotId);
  }

  /** « Rosso 2021 » : nom du produit et millésime, pour le texte alternatif et le nom du fichier. */
  function lotName(lot: any): string {
    return `${productTitle(lot.product)}${lot.year ? ` ${lot.year}` : ""}`;
  }

  /* ——— Swipe ——— */
  let touchX: number | null = null;
  let touchY: number | null = null;
  function onTouchStart(e: TouchEvent) {
    touchX = e.touches[0].clientX;
    touchY = e.touches[0].clientY;
  }
  function onTouchEnd(e: TouchEvent) {
    if (touchX == null || touchY == null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    const dy = e.changedTouches[0].clientY - touchY;
    touchX = touchY = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) goTo(index + (dx < 0 ? 1 : -1));
  }

  function onKey(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.key === "ArrowRight") goTo(index + 1);
    if (e.key === "ArrowLeft") goTo(index - 1);
  }
</script>

<svelte:window onkeydown={onKey} ononline={resumeSync} />

<svelte:head>
  <title>{tasting ? `${tastingTitle(tasting)} — en direct` : "Dégustation"} — Mezzaterra</title>
  <meta name="theme-color" content="#0e1819" />
</svelte:head>

<div class="cave" style="--robe: {style.color}; --robe-light: {style.light};">
  {#if tasting && upcoming}
    <div class="empty">
      <img src="/flyer/logo-text.svg" alt="Mezzaterra" class="logo" />
      <p>La dégustation commence le {formatDateLong(tasting.date).toLowerCase()}.<br />La sélection sera dévoilée au fil de la soirée.</p>
      <a class="ghost-btn" href="/degustations/{tasting.id}">Retour à la dégustation</a>
    </div>
  {:else if !tasting || total === 0}
    <div class="empty">
      <img src="/flyer/logo-text.svg" alt="Mezzaterra" class="logo" />
      <p>{!tasting ? "Cette dégustation est introuvable." : "La sélection de la soirée sera bientôt dévoilée…"}</p>
      <a class="ghost-btn" href="/degustations">Voir les dégustations</a>
    </div>
  {:else}
    <header class="topbar">
      <a href="/degustations/{tasting.id}" class="brand" aria-label="Retour à la dégustation">
        <img src="/flyer/logo-text.svg" alt="Mezzaterra" class="logo" />
      </a>
      <div class="progress">
        <GlassProgress value={index + 1} {total} color={style.color} size="2.6rem" />
        <div class="progress-text">
          <span class="progress-count">{kind.label} {index + 1}<span class="muted"> / {total}</span></span>
          <span class={["live-state", { on: connected }]}>
            <span class="dot" aria-hidden="true"></span>
            {finished ? "Soirée terminée" : connected ? (follow ? "En direct" : "Navigation libre") : "Hors ligne"}
          </span>
        </div>
      </div>
      <button type="button" class="avatar" onclick={() => (showWelcome = true)} aria-label="Mon profil">
        {(profile.firstName || "?").charAt(0).toUpperCase()}
      </button>

      {#if !follow && hostPosition != null && hostPosition !== index}
        <button type="button" class="rejoin" onclick={backToHost} transition:fly={{ y: -8, duration: 200 }}>
          <span class="dot" style="--c: {productStyle(lots[hostPosition]?.product?.product_type).color}" aria-hidden="true"></span>
          <span>{kindInfo(lots[hostPosition]?.product).label} {hostPosition + 1} en cours</span>
          <strong>Rejoindre →</strong>
        </button>
      {/if}
    </header>

    <main class="stage" ontouchstart={onTouchStart} ontouchend={onTouchEnd}>
      {#key index}
        <section
          class="slide"
          in:fly={{ x: 60 * direction, duration: 380, opacity: 0 }}
          aria-live="polite"
        >
          <div class="bottle-wrap">
            <div class="halo" aria-hidden="true"></div>
            <ProductBottle src={current.image_url} alt={productTitle(current.product)} {style} height="min(19rem, 38vh)" />
          </div>

          <div class="identity">
            <span class="eyebrow">
              <span class="robe-dot" aria-hidden="true"></span>{styleLabel(current.product?.product_type)}{current.year ? ` · ${current.year}` : ""}{current.organic ? " · Bio" : ""}
            </span>
            <h1>{productTitle(current.product)}</h1>
            {#if productSubtitle(current.product)}<p class="sub">{productSubtitle(current.product)}</p>{/if}
            {#if current.product?.producer?.name}<p class="producer">{current.product.producer.name}</p>{/if}
            {#if varietiesText(current.lot_variety)}<p class="varieties">{varietiesText(current.lot_variety, true)}</p>{/if}
          </div>

          <div class="panel rating">
            <div class="panel-head">
              <span>Votre note</span>
              {#if savedFlash}
                <span class="saved" transition:fade={{ duration: 150 }}>✓ enregistrée</span>
              {:else if currentRating?.rating}
                <button type="button" class="link-btn unrate" onclick={() => rate(null)}>Retirer</button>
              {/if}
            </div>
            <StarRating value={currentRating?.rating ?? null} size="2.2rem" label="Notez {kind.thisLabel}" onchange={rate} />
            <textarea
              rows="2"
              placeholder="Vos impressions… (fruité, épicé, coup de cœur ?)"
              value={currentRating?.comment ?? ""}
              oninput={onComment}
              maxlength="1000"
            ></textarea>
            {#if photos[current.id]}
              <div class="photo-row">
                <button type="button" class="photo-thumb" onclick={() => openPhoto(current)} aria-label="Voir votre photo">
                  <img src={photos[current.id].url} alt="" />
                </button>
                <span class="photo-caption">{photos[current.id].saved ? "Votre photo" : "Votre photo, à enregistrer"}</span>
                <button type="button" class="link-btn" onclick={() => takePhoto(current.id)}>Reprendre</button>
              </div>
            {:else}
              <button type="button" class="ghost-btn photo-btn" onclick={() => takePhoto(current.id)}>
                <IconCamera size={18} aria-hidden="true" /> Prendre une photo
              </button>
            {/if}
            {#if photoError === current.id}
              <p class="error photo-error" role="alert">Cette photo n’a pas pu être lue par le navigateur.</p>
            {/if}
          </div>

          {#if notes.length || pairings.length}
            <div class="panel">
              <button type="button" class="panel-toggle" onclick={() => (showNotes = !showNotes)} aria-expanded={showNotes}>
                Notes du sommelier & accords <span class={["chev", { open: showNotes }]}>⌄</span>
              </button>
              {#if showNotes}
                <div class="notes" transition:fade={{ duration: 150 }}>
                  {#each notes as n}
                    <p><strong>{n.label}</strong> {n.content}</p>
                  {/each}
                  {#if pairings.length}
                    <div class="pairings">
                      {#each pairings as p}<span>{p}</span>{/each}
                    </div>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}

          <div class="panel want">
            <div>
              <span class="want-title">{isFavorite ? "Dans vos favoris" : "Un coup de cœur ?"}</span>
              <span class="want-price">
                {#if cart[current.id]}{cart[current.id]} bt. dans votre récap, à confirmer{:else if isFavorite}Quantités à choisir dans le récap{:else if current.price}{formatEUR(current.price)} la bouteille{/if}
              </span>
            </div>
            <FavoriteToggle
              active={isFavorite}
              onchange={(on) => setFavorite(current.id, on)}
              label={withVolume(lotName(current), current)}
            />
          </div>
        </section>
      {/key}
    </main>

    <nav class="dots" aria-label="Déroulé de la soirée">
      <button type="button" class="nav-arrow" onclick={() => goTo(index - 1)} disabled={index === 0} aria-label="Précédent">‹</button>
      <div class="dot-col">
        <div class="dot-row">
          {#each lots as w, i}
            {const s = $derived(productStyle(w.product?.product_type))}
            {#if i <= unlocked}
              <button
                type="button"
                class={[
                  "lot-dot",
                  { active: i === index, served: hostPosition != null && i === hostPosition, rated: !!ratings[w.id]?.rating },
                ]}
                style="--c: {s.color}"
                onclick={() => goTo(i)}
                aria-label="{kindInfo(w.product).label} {i + 1} : {productTitle(w.product)}"
                aria-current={i === index}
              ></button>
            {:else}
              <span class="lot-dot locked" aria-label="{i + 1} : à venir" role="img"></span>
            {/if}
          {/each}
        </div>
        <span class="dot-count" aria-hidden="true">{index + 1}<span class="muted"> / {total}</span></span>
      </div>
      <button type="button" class="nav-arrow" onclick={() => goTo(index + 1)} disabled={index >= unlocked} aria-label={index >= unlocked ? (index === total - 1 ? "Dernier produit" : "La suite n’est pas encore servie") : "Suivant"}>›</button>
    </nav>

    <!-- Toujours là : c'est dans le récap qu'on choisit les quantités et qu'on commande. -->
    <button type="button" class="recap-bar" onclick={openRecap}>
      {#if cartCount > 0}
        <span>À confirmer ({cartCount} bt. · {formatEUR(cartTotal)})</span>
        <strong>Confirmer →</strong>
      {:else if favoriteCount}
        <span>Mes favoris ({favoriteCount})</span>
        <strong>{ordered ? "Récap →" : "Commander →"}</strong>
      {:else}
        <span>Récap de la soirée</span>
        <strong>→</strong>
      {/if}
    </button>
  {/if}
</div>

<CaveSheet open={showWelcome} title="Bienvenue 🍷" onclose={saveWelcome} closable={false}>
  <p class="sheet-lead">
    Suivez la soirée pas à pas, notez ce que vous goûtez et mettez de côté vos coups de cœur.
  </p>
  <form onsubmit={preventDefault(saveWelcome)} class="sheet-form">
    <label>Prénom<input bind:value={profile.firstName} autocomplete="given-name" /></label>
    <label>Email <span class="opt">(facultatif)</span>
      <input type="email" bind:value={profile.email} autocomplete="email" />
    </label>
    <button type="submit" class="solid-btn">C’est parti</button>
  </form>
</CaveSheet>

{#snippet recapRow(lot: any, i: number)}
  {const r = $derived(ratings[lot.id])}
  <li>
    {#if i <= unlocked}
      <div class="recap-row">
        <button type="button" class="recap-open" onclick={() => { showRecap = false; goTo(i); }} disabled={sending}>
          <span class="recap-num" style="--c: {productStyle(lot.product?.product_type).color}">{i + 1}</span>
          <span>
            <span class="recap-name">{withVolume(lotName(lot), lot)}</span>
            <span class="recap-meta">
              {#if lot.price}{formatEUR(lot.price)}{/if}
              {#if r?.rating}<StarRating value={r.rating} readonly size="0.85rem" />{/if}
            </span>
          </span>
          {#if photos[lot.id]}<img class="recap-photo" src={photos[lot.id].url} alt="" />{/if}
        </button>
        <FavoriteToggle active={!!favorites[lot.id]} onchange={(on) => setFavorite(lot.id, on)} label={withVolume(lotName(lot), lot)} size="sm" />
        <QtyStepper value={cart[lot.id] ?? 0} onchange={(q) => setQty(lot.id, q)} size="sm" disabled={sending} />
      </div>
      {#if r?.comment}<p class="recap-comment">« {r.comment} »</p>{/if}
    {:else}
      <span class="recap-locked"><span class="recap-num" style="--c: var(--mz-cave-faint)">{i + 1}</span> À venir…</span>
    {/if}
  </li>
{/snippet}

<!-- Pas de fermeture pendant la confirmation : un ajout fait entre-temps serait effacé avec le panier. -->
<CaveSheet
  open={showRecap}
  title={sendResult === "ok" ? `Merci ${profile.firstName} !` : "Votre soirée"}
  onclose={() => (showRecap = false)}
  locked={sending}
>
  {#if sendResult === "ok"}
    <p class="sheet-lead">Votre commande est confirmée. On prépare vos bouteilles et on revient vers vous très vite.</p>
    <button type="button" class="solid-btn" onclick={() => { showRecap = false; sendResult = null; }}>Continuer la dégustation</button>
  {:else}
    <p class="sheet-lead">
      Vous avez noté {ratedCount} sur {total}. Choisissez vos quantités : rien n’est commandé tant que vous n’avez pas confirmé.
    </p>
    {#if ordered}
      <p class="ordered">✓ Déjà commandé ce soir : {ordered} bt. Vous pouvez encore en ajouter, ce sera une nouvelle commande.</p>
    {/if}
    {#if recapGroups.favorite.length}
      <h3 class="recap-title">Vos favoris</h3>
      <ol class="recap">
        {#each recapGroups.favorite as { lot, i } (lot.id)}{@render recapRow(lot, i)}{/each}
      </ol>
    {/if}
    {#if recapGroups.other.length}
      {#if recapGroups.favorite.length}<h3 class="recap-title">Le reste de la soirée</h3>{/if}
      <ol class="recap">
        {#each recapGroups.other as { lot, i } (lot.id)}{@render recapRow(lot, i)}{/each}
      </ol>
    {/if}

    {#if cartCount > 0}
      <p class="cart-total">{cartCount} bt. · total indicatif <strong>{formatEUR(cartTotal)}</strong></p>

      {#if sendResult === "offline"}
        <p class="offline">
          Impossible de confirmer pour l’instant : votre sélection reste enregistrée sur ce téléphone.
          Montrez cet écran à l’équipe Mezzaterra, on s’en occupe !
        </p>
      {/if}

      <form onsubmit={preventDefault(confirmOrder)} class="sheet-form">
        {#if editingContact}
          <div class="row">
            <label>Prénom *<input bind:value={profile.firstName} autocomplete="given-name" required /></label>
            <label>Nom<input bind:value={profile.lastName} autocomplete="family-name" /></label>
          </div>
          <div class="row">
            <label>Email<input type="email" bind:value={profile.email} autocomplete="email" /></label>
            <label>Téléphone<input type="tel" bind:value={profile.phone} autocomplete="tel" /></label>
          </div>
        {:else}
          <p class="contact">
            <span>Au nom de <strong>{guestName(profile)}</strong> · {profile.email || profile.phone}</span>
            <button type="button" class="link-btn" onclick={() => (editingContact = true)}>Modifier</button>
          </p>
        {/if}
        {#if sendError}<p class="error" role="alert">{sendError}</p>{/if}
        <button type="submit" class="solid-btn" disabled={sending}>
          {sending ? "Confirmation…" : "Confirmer ma commande"}
        </button>
        <p class="fine">Aucun paiement maintenant : nous vous recontactons pour la livraison.</p>
      </form>
    {:else}
      <p class="fine">Ajoutez des bouteilles avec + pour passer commande.</p>
    {/if}
  {/if}
</CaveSheet>

<!-- Un seul champ pour toute la page : il ouvre directement l'appareil photo du téléphone. -->
<input bind:this={photoInput} type="file" accept="image/*" capture="environment" hidden onchange={onPhotoPicked} />

<CaveSheet open={showPhoto} title="Votre photo" onclose={() => (showPhoto = false)}>
  {#if viewedLot && photos[viewedLot.id]}
    {const photo = $derived(photos[viewedLot.id])}
    <img class="photo-full" src={photo.url} alt="Votre photo : {lotName(viewedLot)}" />
    {#if photo.saved}
      <p class="sheet-lead">Elle reste dans ce navigateur, sur ce téléphone : enregistrez-la pour la garder.</p>
    {:else}
      <p class="offline">Ce navigateur n’a pas pu la garder : enregistrez-la maintenant, elle disparaîtra en quittant la page.</p>
    {/if}
    <div class="photo-actions">
      <button type="button" class="solid-btn" onclick={() => exportPhoto(photo.blob, lotName(viewedLot))}>
        <IconShare size={18} aria-hidden="true" /> Enregistrer
      </button>
      <button type="button" class="ghost-btn" onclick={() => takePhoto(viewedLot.id)}>
        <IconCamera size={18} aria-hidden="true" /> Reprendre
      </button>
      {#if confirmDelete}
        <button type="button" class="link-btn danger" onclick={() => removePhoto(viewedLot.id)}>Oui, supprimer la photo</button>
      {:else}
        <button type="button" class="link-btn" onclick={() => (confirmDelete = true)}>Supprimer…</button>
      {/if}
    </div>
  {/if}
</CaveSheet>

<style>
  .cave {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    background:
      radial-gradient(ellipse 80% 45% at 50% 18%, color-mix(in srgb, var(--robe) 28%, transparent), transparent 70%),
      var(--mz-cave-bg);
    color: var(--mz-cave-text);
    font-family: var(--mz-font-body);
    transition: background 0.8s ease;
    padding-bottom: calc(10rem + env(safe-area-inset-bottom));
  }

  .logo {
    height: 1.7rem;
    width: auto;
    filter: brightness(0) invert(0.92);
  }

  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1.25rem;
    padding: 2rem;
    text-align: center;
    color: var(--mz-cave-muted);
  }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 1rem;
    padding: 0.75rem 1rem;
    background: color-mix(in srgb, var(--mz-cave-bg) 82%, transparent);
    backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--mz-cave-line);
  }

  .brand {
    display: flex;
  }

  .progress {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    color: var(--mz-cave-muted);
  }

  .progress-text {
    display: flex;
    flex-direction: column;
    line-height: 1.2;
  }

  .progress-count {
    font-family: var(--mz-font-display);
    font-size: 1.1rem;
    color: var(--mz-cave-text);
  }

  .muted {
    color: var(--mz-cave-muted);
  }

  .live-state {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.72rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .live-state .dot {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    background: var(--mz-cave-muted);
  }

  .live-state.on .dot {
    --mz-pulse: var(--mz-live);
    background: var(--mz-pulse);
    animation: mz-pulse 1.8s ease-out infinite;
  }

  .avatar {
    width: 2.2rem;
    height: 2.2rem;
    border-radius: 50%;
    border: 1px solid var(--mz-cave-line);
    background: var(--mz-cave-surface-2);
    color: var(--mz-cave-text);
    font-weight: 700;
    cursor: pointer;
  }

  /* Accrochée sous la barre (hors du flux) : n'enfonce pas la page quand elle apparaît. */
  .rejoin {
    position: absolute;
    top: calc(100% + 0.6rem);
    left: 50%;
    translate: -50% 0;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    white-space: nowrap;
    padding: 0.45rem 0.9rem 0.45rem 0.75rem;
    border-radius: var(--mz-radius-pill);
    border: 1px solid var(--mz-cave-line);
    background: var(--mz-cave-surface-2);
    color: var(--mz-cave-muted);
    font: inherit;
    font-size: 0.8rem;
    cursor: pointer;
    box-shadow: var(--mz-shadow);
  }

  .rejoin strong {
    color: var(--mz-cave-text);
    font-weight: 600;
  }

  .rejoin .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--c);
  }

  .stage {
    flex: 1;
    width: 100%;
    max-width: 34rem;
    margin: 0 auto;
    padding: 1rem 1.1rem 1.5rem;
    overflow: hidden;
  }

  .slide {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .bottle-wrap {
    position: relative;
    display: flex;
    justify-content: center;
    padding-top: 0.5rem;
  }

  .halo {
    position: absolute;
    inset: 15% 20% 0;
    background: radial-gradient(circle at 50% 70%, color-mix(in srgb, var(--robe-light) 55%, transparent), transparent 65%);
    filter: blur(24px);
    opacity: 0.55;
  }

  .bottle-wrap :global(.bottle img),
  .bottle-wrap :global(.bottle svg) {
    filter: drop-shadow(0 18px 24px rgba(0, 0, 0, 0.55));
  }

  .identity {
    text-align: center;
  }

  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--mz-cave-muted);
  }

  .robe-dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--robe);
    box-shadow: 0 0 10px var(--robe-light);
  }

  h1 {
    margin: 0.35rem 0 0.2rem;
    font-family: var(--mz-font-display);
    font-weight: 500;
    font-size: clamp(1.9rem, 8vw, 2.6rem);
    line-height: 1.05;
    letter-spacing: -0.01em;
  }

  .sub,
  .producer,
  .varieties {
    margin: 0.1rem 0 0;
    color: var(--mz-cave-muted);
  }

  .producer {
    color: var(--mz-cave-text);
    font-weight: 600;
  }

  .varieties {
    font-style: italic;
    font-size: 0.92rem;
  }

  .panel {
    background: var(--mz-cave-surface);
    border: 1px solid var(--mz-cave-line);
    border-radius: var(--mz-radius);
    padding: 1rem 1.1rem;
  }

  .panel-head,
  .recap-title {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--mz-cave-muted);
  }

  .panel-head {
    display: flex;
    justify-content: space-between;
    margin-bottom: 0.5rem;
  }

  .saved {
    color: var(--mz-cave-success);
    text-transform: none;
    letter-spacing: 0;
  }

  .rating {
    display: flex;
    flex-direction: column;
    align-items: center;
    color: var(--mz-cave-text);
  }

  .rating .panel-head {
    width: 100%;
  }

  /* Dans l'en-tête sans le faire grandir ; la zone de tap atteint 44 px. */
  .rating .unrate {
    margin: -0.95rem -0.75rem;
    padding: 0.95rem 0.75rem;
    font-size: inherit;
    letter-spacing: 0;
    text-transform: none;
    color: var(--mz-cave-muted);
  }

  textarea,
  .sheet-form input {
    width: 100%;
    font: inherit;
    font-size: 1rem;
    color: inherit;
    background: var(--mz-cave-surface-2);
    border: 1px solid var(--mz-cave-line);
    border-radius: 10px;
    padding: 0.65rem 0.8rem;
    resize: vertical;
  }

  .rating textarea {
    margin-top: 0.75rem;
  }

  .ghost-btn.photo-btn {
    margin-top: 0.75rem;
    padding-block: 0.6rem;
  }

  .error.photo-error {
    margin-top: 0.5rem;
    font-size: 0.9rem;
  }

  .photo-row {
    margin-top: 0.75rem;
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .photo-thumb {
    flex-shrink: 0;
    width: 3.5rem;
    height: 3.5rem;
    padding: 0;
    border: 1px solid var(--mz-cave-line);
    border-radius: var(--mz-radius-sm);
    overflow: hidden;
    background: var(--mz-cave-sunk);
    cursor: pointer;
  }

  .photo-thumb img,
  .recap-photo {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .photo-caption {
    flex: 1;
    font-size: 0.9rem;
    color: var(--mz-cave-muted);
  }

  .photo-full {
    display: block;
    width: 100%;
    max-height: 60vh;
    object-fit: contain;
    border-radius: var(--mz-radius);
    background: var(--mz-cave-sunk);
    margin-bottom: 1rem;
  }

  .photo-actions {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .photo-actions .link-btn {
    align-self: center;
    margin-top: 0.2rem;
  }

  textarea:focus,
  .sheet-form input:focus {
    outline: none;
    border-color: var(--robe-light);
  }

  textarea::placeholder {
    color: var(--mz-cave-muted);
  }

  .panel-toggle {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    background: none;
    border: none;
    padding: 0;
    color: var(--mz-cave-text);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .chev {
    transition: transform 0.2s ease;
  }

  .chev.open {
    transform: rotate(180deg);
  }

  .notes {
    margin-top: 0.75rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    color: var(--mz-cave-muted);
    line-height: 1.5;
  }

  .notes p {
    margin: 0;
  }

  .notes strong {
    color: var(--mz-cave-text);
    font-family: var(--mz-font-display);
    font-weight: 500;
    margin-right: 0.25rem;
  }

  .pairings {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.25rem;
  }

  .pairings span {
    padding: 0.25rem 0.65rem;
    border-radius: var(--mz-radius-pill);
    background: var(--mz-cave-surface-2);
    color: var(--mz-cave-text);
    font-size: 0.82rem;
  }

  .want {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    background: linear-gradient(120deg, color-mix(in srgb, var(--robe) 35%, var(--mz-cave-surface)), var(--mz-cave-surface));
  }

  .want-title {
    display: block;
    font-family: var(--mz-font-display);
    font-size: 1.3rem;
  }

  .want-price {
    font-size: 0.85rem;
    color: var(--mz-cave-muted);
  }

  .dots {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 10;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.75rem calc(0.6rem + env(safe-area-inset-bottom));
    background: color-mix(in srgb, var(--mz-cave-bg) 88%, transparent);
    backdrop-filter: blur(10px);
    border-top: 1px solid var(--mz-cave-line);
  }

  .nav-arrow {
    min-width: 2.8rem;
    height: 2.8rem;
    padding: 0 0.6rem;
    border-radius: var(--mz-radius-pill);
    border: 1px solid var(--mz-cave-line);
    background: var(--mz-cave-surface);
    color: var(--mz-cave-text);
    font: inherit;
    font-size: 1.5rem;
    cursor: pointer;
  }

  .nav-arrow:disabled {
    opacity: 0.3;
  }

  .dot-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    min-width: 0;
  }

  .dot-count {
    font-size: 0.75rem;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    color: var(--mz-cave-text);
  }

  .dot-row {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
  }

  .lot-dot {
    width: 0.85rem;
    height: 0.85rem;
    padding: 0;
    border-radius: 50%;
    border: 2px solid var(--c);
    background: transparent;
    cursor: pointer;
    transition: transform 0.25s var(--mz-ease);
  }

  .lot-dot.locked {
    border-color: var(--mz-cave-faint);
    cursor: default;
  }

  .recap-locked {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.25rem 0;
    color: var(--mz-cave-muted);
    font-style: italic;
  }

  .lot-dot.rated {
    background: var(--c);
  }

  .lot-dot.active {
    transform: scale(1.45);
    box-shadow: 0 0 0 3px var(--mz-cave-faint);
  }

  /* Le produit servi pulse comme la pastille « En direct », seulement quand on regarde ailleurs. */
  .lot-dot.served:not(.active) {
    --mz-pulse: var(--mz-live);
    animation: mz-pulse 1.8s ease-out infinite;
  }

  @media (prefers-reduced-motion: reduce) {
    .lot-dot.served:not(.active) {
      animation: none;
      box-shadow: 0 0 0 2px var(--mz-live);
    }
  }

  .recap-bar {
    position: fixed;
    left: 50%;
    bottom: calc(4.6rem + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    z-index: 11;
    width: min(32rem, calc(100% - 2rem));
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.85rem 1.2rem;
    border-radius: var(--mz-radius-pill);
    border: none;
    background: var(--mz-cave-text);
    color: var(--mz-cave-bg);
    font: inherit;
    cursor: pointer;
    box-shadow: var(--mz-shadow-lg);
  }

  /* ——— Feuilles (CaveSheet) ——— */
  .sheet-lead {
    margin: 0 0 1.1rem;
    color: var(--mz-cave-muted);
    line-height: 1.5;
  }

  .sheet-form {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
  }

  .sheet-form label {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--mz-cave-muted);
  }

  .opt {
    font-weight: 400;
  }

  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.75rem;
  }

  .solid-btn,
  .ghost-btn {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    gap: 0.45rem;
    padding: 0.85rem 1.2rem;
    border-radius: var(--mz-radius-pill);
    font: inherit;
    font-weight: 600;
    text-decoration: none;
    cursor: pointer;
  }

  .solid-btn {
    border: none;
    background: var(--mz-cave-text);
    color: var(--mz-cave-bg);
  }

  .solid-btn:disabled {
    opacity: 0.5;
  }

  .ghost-btn {
    border: 1px solid var(--mz-cave-line);
    background: transparent;
    color: var(--mz-cave-text);
  }

  .cart-total {
    display: flex;
    justify-content: space-between;
    margin: 0 0 1rem;
    color: var(--mz-cave-muted);
  }

  .cart-total strong {
    color: var(--mz-cave-text);
    font-size: 1.15rem;
  }

  .offline {
    padding: 0.8rem 1rem;
    border-radius: 10px;
    background: color-mix(in srgb, var(--mz-cave-warning) 15%, transparent);
    color: var(--mz-cave-warning);
    line-height: 1.45;
  }

  .ordered {
    margin: 0 0 1.1rem;
    padding: 0.7rem 0.9rem;
    border-radius: 10px;
    background: color-mix(in srgb, var(--mz-cave-success) 12%, transparent);
    color: var(--mz-cave-success);
    line-height: 1.45;
  }

  .error {
    margin: 0;
    color: var(--mz-cave-danger);
  }

  .contact {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
    margin: 0;
    color: var(--mz-cave-muted);
    overflow-wrap: anywhere;
  }

  .contact strong {
    color: var(--mz-cave-text);
  }

  .link-btn {
    flex-shrink: 0;
    padding: 0;
    border: none;
    background: none;
    color: var(--mz-cave-text);
    font: inherit;
    font-size: 0.9rem;
    text-decoration: underline;
    cursor: pointer;
  }

  .link-btn.danger {
    color: var(--mz-cave-danger);
  }

  .recap-photo {
    flex-shrink: 0;
    width: 2rem;
    height: 2rem;
    margin-left: auto;
    border-radius: var(--mz-radius-sm);
  }

  .fine {
    margin: 0;
    font-size: 0.8rem;
    color: var(--mz-cave-muted);
    text-align: center;
  }

  .recap {
    list-style: none;
    margin: 0 0 1.25rem;
    padding: 0;
  }

  .recap-title {
    margin: 0 0 0.25rem;
  }

  .recap li {
    border-bottom: 1px solid var(--mz-cave-line);
    padding: 0.5rem 0;
  }

  .recap-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  .recap-open {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    background: none;
    border: none;
    padding: 0.25rem 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .recap-meta {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.82rem;
    color: var(--mz-cave-muted);
    font-variant-numeric: tabular-nums;
  }

  .recap-num {
    flex-shrink: 0;
    width: 1.7rem;
    height: 1.7rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--c);
    color: var(--mz-on-brand);
    font-size: 0.85rem;
    font-weight: 700;
  }

  .recap-name {
    display: block;
    font-family: var(--mz-font-display);
    font-size: 1.1rem;
    line-height: 1.2;
  }

  .recap-comment {
    margin: 0.2rem 0 0 2.45rem;
    font-style: italic;
    color: var(--mz-cave-muted);
    font-size: 0.9rem;
  }
</style>
