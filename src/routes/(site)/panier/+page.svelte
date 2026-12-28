<script lang="ts">
  import { onMount } from "svelte";
  import { refreshAll } from "$app/navigation";
  import { supabase } from "#lib/supabase.ts";
  import { cart, CART_MAX_PER_LOT } from "#lib/cart.svelte.ts";
  import { attemptFor, awaitConfirmation, forgetAttempt, leaveAttempt } from "#lib/orderAttempt.ts";
  import { ONLINE_PAYMENT_METHODS, PAY_ON_DELIVERY_METHODS } from "#lib/paymentMethods.ts";
  import { contactHref } from "#lib/contact.ts";
  import { fetchAvailability, type AvailabilityOf } from "#lib/publicData.ts";
  import { lotLabelSelect, lotShortLabel, productStyle } from "#lib/products.ts";
  import { lotHref } from "#lib/productKinds.ts";
  import { formatEUR } from "#lib/format.ts";
  import ProductBottle from "#lib/components/site/ProductBottle.svelte";
  import QtyStepper from "#lib/components/site/QtyStepper.svelte";
  import TurnstileWidget, { TURNSTILE_ON } from "#lib/components/site/TurnstileWidget.svelte";

  /**
   * Panier de la boutique en ligne : lignes (lues ici, prix du moment), retrait ou livraison,
   * coordonnées, puis /api/order : paiement Stripe, ou commande à payer à la réception selon le réglage
   * de la boutique. La commande revérifie prix et stock.
   */
  let { data } = $props();

  let lots = $state<Record<string, any>>({});
  /** Lots déjà cherchés en base : un autre pas encore lu n'est pas « plus en vente ». */
  let checked = $state.raw<string[]>([]);
  let availability = $state<AvailabilityOf | null>(null);
  let loading = $state(true);
  /* Lecture des lots impossible (réseau) : rien n'est présenté comme retiré de la vente. */
  let loadFailed = $state(false);

  let fulfilment = $state<"pickup" | "delivery">("pickup");
  let form = $state({ first_name: "", last_name: "", email: "", phone: "", address_line_1: "", zip_code: "", city: "", note: "" });
  let ageOk = $state(false);
  let termsOk = $state(false);
  let submitting = $state(false);
  let error = $state("");
  let captcha = $state<TurnstileWidget>();
  let turnstileToken = $state("");

  let canDeliver = $derived(data.shop.deliveryPostcodes.length > 0);
  let lines = $derived(
    Object.entries(cart.items)
      .map(([id, quantity]) => ({ id, quantity, lot: lots[id] }))
      .filter((l) => l.lot),
  );
  /* Lots du panier qui ne sont plus en vente (abandonnés, sans prix) : à retirer avant de payer. */
  let unavailable = $derived(Object.keys(cart.items).filter((id) => checked.includes(id) && !lots[id]));
  /* Additionné en centimes, comme en base : 99,99999999999999 € manquerait la livraison offerte dès 100 €. */
  let subtotal = $derived(lines.reduce((n, l) => n + Math.round(l.lot.price * 100) * l.quantity, 0) / 100);
  /* Même règle que create_web_order : offerte dès le seuil (montant des bouteilles). */
  let freeDelivery = $derived(data.shop.freeDeliveryFrom != null && subtotal >= data.shop.freeDeliveryFrom);
  /* Livraison facturée (frais non nuls, seuil non atteint) : son prix et « offerte dès » s'affichent. */
  let deliveryCharged = $derived(data.shop.deliveryFee > 0 && !freeDelivery);
  let fee = $derived(fulfilment === "delivery" && deliveryCharged ? data.shop.deliveryFee : 0);
  let zipOutOfZone = $derived(fulfilment === "delivery" && form.zip_code.trim().length >= 4 && !data.shop.deliveryPostcodes.includes(form.zip_code.trim()));

  onMount(async () => {
    if (!data.shop.open) return;
    cart.load();
    /* Retour arrière depuis Stripe : libéré avant de lire la disponibilité, sinon ses propres bouteilles
       passeraient pour épuisées. */
    if (await leavePrevious()) return;
    await loadLots();
    loading = false;
  });

  /* Vin ajouté depuis un autre onglet. */
  $effect(() => {
    if (!loading && Object.keys(cart.items).some((id) => !checked.includes(id))) void loadLots();
  });

  /** Tentative laissée en plan : abandonnée ; vrai si elle est en fait passée (départ vers sa confirmation). */
  async function leavePrevious(): Promise<boolean> {
    const { url } = await leaveAttempt();
    if (url) window.location.href = url;
    return !!url;
  }

  /** Prix et disponibilité du moment des lots du panier. */
  async function loadLots() {
    const ids = Object.keys(cart.items);
    const [lotRes, avail] = await Promise.all([
      ids.length
        ? supabase.from("lot").select(`id, price, image_url, ${lotLabelSelect("product_type ( name, category, kind )")}`).in("id", ids).is("discontinued_at", null).gt("price", 0)
        : Promise.resolve({ data: [] }),
      fetchAvailability(ids),
    ]);
    loadFailed = "error" in lotRes && !!lotRes.error;
    lots = Object.fromEntries(((lotRes.data ?? []) as any[]).map((l) => [l.id, l]));
    availability = avail;
    checked = ids;
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = "";
    if (TURNSTILE_ON && !turnstileToken) {
      error = "Merci de confirmer que vous n’êtes pas un robot.";
      return;
    }
    submitting = true;
    const order = {
      items: lines.map((l) => ({ lot_id: l.id, quantity: l.quantity })),
      payment: data.shop.onlinePayment ? "online" : "on_delivery",
      fulfilment,
      ...form,
      age_ok: ageOk,
      terms_ok: termsOk,
    };
    try {
      /* Commande changée après une réponse perdue : la précédente est d'abord abandonnée. */
      const content = JSON.stringify(order);
      const previous = await leaveAttempt(content);
      if (previous.url) return void (window.location.href = previous.url);
      if (!previous.left) throw new Error("Votre commande précédente n’a pas pu être vérifiée. Merci de réessayer dans un instant.");
      const res = await fetch("/api/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...order,
          attempt_id: attemptFor(content),
          total_cents: Math.round((subtotal + fee) * 100),
          turnstileToken,
        }),
      });
      const body = await res.json().catch(() => null);
      /* Refus de create_web_order : cette tentative n'a pas (ou plus) de commande. Prix, stock ou réglages
         ont pu changer : le panier affiche ceux du moment avant de valider de nouveau. Tout autre échec
         garde la tentative, sa commande existe peut-être. */
      if (res.status === 409) {
        forgetAttempt();
        await Promise.all([loadLots(), refreshAll()]);
      }
      if (!res.ok || !body?.url) throw new Error(body?.message || "La commande n’a pas pu être créée. Merci de réessayer.");
      if (body.id) awaitConfirmation(body.id);
      /* Vers la page de paiement Stripe, ou la confirmation ; « submitting » reste vrai jusqu'au départ. */
      window.location.href = body.url;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      submitting = false;
      captcha?.reset();
    }
  }
</script>

<!-- Retour arrière depuis Stripe ou la confirmation : la page revient du cache, le bouton redevient
     cliquable et le panier est relu (vidé par la confirmation : pas de seconde commande). Un paiement
     laissé en plan est d'abord fermé et ses bouteilles libérées. -->
<svelte:window
  onpageshow={async (e) => {
    if (!e.persisted) return;
    cart.load(true);
    if (!(await leavePrevious())) submitting = false;
  }}
/>

<svelte:head>
  <title>Panier — Mezzaterra</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="mz-container mz-section">
  <h1 class="mz-display mz-h2">Votre panier</h1>

  {#if !data.shop.open}
    <p class="mz-lead">La commande en ligne ouvre bientôt. En attendant, <a class="mz-link" href={contactHref("commande")}>écrivez-nous</a> pour commander.</p>
  {:else if loading}
    <p class="mz-muted">Chargement du panier…</p>
  {:else if loadFailed}
    <p class="mz-feedback mz-feedback--error">Le panier n’a pas pu se charger. <a class="mz-link" href="/panier" data-sveltekit-reload>Réessayer</a></p>
  {:else if !lines.length && !unavailable.length}
    <p class="mz-empty">Votre panier est vide. <a class="mz-link" href="/vins">Voir le catalogue →</a></p>
  {:else}
    <div class="layout">
      <section class="mz-card lines" aria-label="Articles">
        {#each lines as line (line.id)}
          {const stock = $derived(availability?.(line.id))}
          <div class="line">
            <a class="thumb" href={lotHref(line.lot)} tabindex="-1" aria-hidden="true">
              <ProductBottle src={line.lot.image_url} style={productStyle(line.lot.product?.product_type)} height="4.75rem" />
            </a>
            <div class="line-text">
              {#if line.lot.product?.producer?.name}<span class="mz-eyebrow">{line.lot.product.producer.name}</span>{/if}
              <a class="name" href={lotHref(line.lot)}>{lotShortLabel(line.lot)}</a>
              <span class="mz-muted unit">{formatEUR(line.lot.price)} la bouteille</span>
              {#if stock && !stock.in_stock}<span class="warn">Épuisé : retirez-le du panier</span>{/if}
            </div>
            <div class="qty">
              <QtyStepper value={line.quantity} onchange={(q) => cart.set(line.id, q)} size="sm" tone="paper" max={CART_MAX_PER_LOT} />
            </div>
            <span class="num">{formatEUR(line.lot.price * line.quantity)}</span>
          </div>
        {/each}
        {#if unavailable.length}
          <p class="warn">
            {unavailable.length > 1 ? `${unavailable.length} produits ne sont plus en vente` : "Un produit n’est plus en vente"}.
            <button type="button" class="mz-link link-button" onclick={() => unavailable.forEach((id) => cart.set(id, 0))}>Les retirer</button>
          </p>
        {/if}
        <div class="totals">
          {#if fee > 0}
            <p><span>Sous-total</span><span class="num">{formatEUR(subtotal)}</span></p>
            <p><span>Livraison</span><span class="num">{formatEUR(fee)}</span></p>
          {/if}
          <p class="grand"><span>Total</span><span class="num">{formatEUR(subtotal + fee)}</span></p>
        </div>
      </section>

      <form class="mz-card checkout" onsubmit={submit}>
        <fieldset class="choices">
          <legend class="mz-eyebrow mz-eyebrow--heading">Retrait ou livraison</legend>
          <label class="choice">
            <input type="radio" name="fulfilment" value="pickup" bind:group={fulfilment} />
            <span class="choice-text">
              <span class="choice-head"><strong>Retrait</strong><span>Gratuit</span></span>
              {#if data.shop.pickupAddress}<span>{data.shop.pickupAddress}</span>{/if}
              <span class="mz-muted">Nous vous contactons pour convenir d’un moment.</span>
            </span>
          </label>
          {#if canDeliver}
            <label class="choice">
              <input type="radio" name="fulfilment" value="delivery" bind:group={fulfilment} />
              <span class="choice-text">
                <span class="choice-head">
                  <strong>Livraison à domicile</strong>
                  <span>{deliveryCharged ? formatEUR(data.shop.deliveryFee) : "Offerte"}</span>
                </span>
                <span class="mz-muted">
                  Par nos soins, aux codes postaux {data.shop.deliveryPostcodes.join(", ")}.{#if deliveryCharged && data.shop.freeDeliveryFrom != null}
                    Offerte dès {formatEUR(data.shop.freeDeliveryFrom)} d’achat.{/if}
                </span>
              </span>
            </label>
          {/if}
        </fieldset>

        <fieldset class="fields">
          <legend class="mz-eyebrow mz-eyebrow--heading">Vos coordonnées</legend>
          <div class="mz-field"><label for="o-first">Prénom</label><input id="o-first" autocomplete="given-name" required bind:value={form.first_name} /></div>
          <div class="mz-field"><label for="o-last">Nom</label><input id="o-last" autocomplete="family-name" required bind:value={form.last_name} /></div>
          <div class="mz-field"><label for="o-email">Email</label><input id="o-email" type="email" autocomplete="email" required bind:value={form.email} /></div>
          <div class="mz-field"><label for="o-phone">Téléphone</label><input id="o-phone" type="tel" autocomplete="tel" required bind:value={form.phone} /></div>
          {#if fulfilment === "delivery"}
            <div class="mz-field wide"><label for="o-address">Adresse</label><input id="o-address" autocomplete="street-address" required bind:value={form.address_line_1} /></div>
            <div class="mz-field">
              <label for="o-zip">Code postal</label>
              <input id="o-zip" inputmode="numeric" autocomplete="postal-code" required bind:value={form.zip_code} aria-invalid={zipOutOfZone} />
            </div>
            <div class="mz-field"><label for="o-city">Localité</label><input id="o-city" autocomplete="address-level2" required bind:value={form.city} /></div>
            {#if zipOutOfZone}<p class="warn wide">Nous ne livrons pas encore à ce code postal : choisissez le retrait.</p>{/if}
          {/if}
          <div class="mz-field wide"><label for="o-note">Un mot pour nous (facultatif)</label><textarea id="o-note" rows="2" maxlength="500" bind:value={form.note}></textarea></div>
        </fieldset>

        <label class="check"><input type="checkbox" required bind:checked={ageOk} /> J’ai 16 ans ou plus.</label>
        <label class="check">
          <input type="checkbox" required bind:checked={termsOk} />
          <span>J’accepte les <a class="mz-link" href="/conditions-de-vente" target="_blank">conditions de vente</a>.</span>
        </label>

        <TurnstileWidget
          bind:this={captcha}
          bind:token={turnstileToken}
          action="commande"
          onloaderror={() => (error = "La vérification anti-robot n’a pas pu se charger. Rechargez la page.")}
        />

        <button class="mz-btn mz-btn--block" type="submit" disabled={submitting || !lines.length || unavailable.length > 0 || zipOutOfZone}>
          {#if submitting}
            {data.shop.onlinePayment ? "Ouverture du paiement…" : "Envoi de la commande…"}
          {:else}
            {data.shop.onlinePayment ? "Payer" : "Commander"} {formatEUR(subtotal + fee)}
          {/if}
        </button>
        <p class="mz-muted small">
          {#if data.shop.onlinePayment}
            Paiement sécurisé par Stripe : {ONLINE_PAYMENT_METHODS}.
          {:else}
            Paiement à la réception, {PAY_ON_DELIVERY_METHODS}.
          {/if}
          Livraison et retrait en Belgique uniquement.
        </p>
        {#if error}<p class="mz-feedback mz-feedback--error" role="alert">{error}</p>{/if}
      </form>
    </div>
  {/if}
</div>

<style>
  h1 {
    margin-bottom: 1.5rem;
  }

  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
    gap: 1.5rem;
    align-items: start;
  }

  .lines,
  .checkout {
    padding: 1.5rem;
  }

  .line {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr) auto 5.5rem;
    gap: 1rem;
    align-items: center;
    padding: 1rem 0;
    border-bottom: 1px solid var(--mz-line-soft);
  }

  .line:first-child {
    padding-top: 0;
  }

  .thumb {
    display: flex;
    justify-content: center;
  }

  .line-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.1rem;
    min-width: 0;
  }

  /* Comme le titre des cartes produit (pas .mz-display, réglé pour les grands titres). */
  .name {
    font-family: var(--mz-font-display);
    font-weight: 500;
    color: var(--mz-teal);
    font-size: 1.2rem;
    line-height: 1.2;
    text-decoration: none;
  }

  .name:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .unit {
    font-size: 0.9rem;
  }

  .num {
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .totals p {
    display: flex;
    justify-content: space-between;
    margin: 0.6rem 0 0;
  }

  .totals .grand {
    font-weight: 600;
    font-size: 1.1rem;
    color: var(--mz-teal);
  }

  .warn {
    color: var(--mz-danger);
    font-size: 0.9rem;
  }

  .link-button {
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    cursor: pointer;
  }

  .checkout {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  fieldset {
    border: none;
    margin: 0;
    padding: 0;
  }

  .fields {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.8rem;
  }

  .fields legend {
    grid-column: 1 / -1;
  }

  .wide {
    grid-column: 1 / -1;
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .choice {
    display: flex;
    gap: 0.7rem;
    align-items: flex-start;
    padding: 0.85rem 1rem;
    line-height: 1.45;
    border: 1px solid var(--mz-line);
    border-radius: var(--mz-radius-sm);
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background-color 0.15s ease;
  }

  .choice:hover {
    border-color: var(--mz-teal-soft);
  }

  .choice:has(input:checked) {
    border-color: var(--mz-teal);
    background: var(--mz-teal-wash);
  }

  .choice input {
    margin-top: 0.3rem;
  }

  .choice-text {
    display: flex;
    flex: 1;
    flex-direction: column;
  }

  .choice-head {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
  }

  .check {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
    cursor: pointer;
  }

  .small {
    margin: 0;
    font-size: 0.85rem;
  }

  @media (max-width: 860px) {
    .layout {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 520px) {
    .fields {
      grid-template-columns: 1fr;
    }

    .line {
      grid-template-columns: 3rem minmax(0, 1fr) auto;
      row-gap: 0.6rem;
    }

    .thumb {
      grid-row: span 2;
    }

    .line-text {
      grid-column: 2 / -1;
    }

    .qty {
      justify-self: start;
    }
  }
</style>
