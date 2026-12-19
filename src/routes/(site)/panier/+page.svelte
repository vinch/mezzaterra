<script lang="ts">
  import { onMount } from "svelte";
  import { supabase } from "$lib/supabase";
  import { cart, CART_MAX_PER_LOT } from "$lib/cart.svelte";
  import { ONLINE_PAYMENT_METHODS, PAY_ON_DELIVERY_METHODS } from "$lib/paymentMethods";
  import { contactHref } from "$lib/contact";
  import { fetchAvailability, type AvailabilityOf } from "$lib/publicData";
  import { LOT_LABEL_SELECT, lotLabel } from "$lib/products";
  import { lotHref } from "$lib/productKinds";
  import { formatEUR } from "$lib/format";
  import QtyStepper from "$lib/components/site/QtyStepper.svelte";
  import TurnstileWidget, { TURNSTILE_ON } from "$lib/components/site/TurnstileWidget.svelte";

  /**
   * Panier de la boutique en ligne : lignes (lues ici, prix du moment), retrait ou livraison,
   * coordonnées, puis /api/order : paiement Stripe, ou commande à payer à la remise selon le réglage
   * de la boutique. La commande revérifie prix et stock.
   */
  let { data } = $props();

  let lots = $state<Record<string, any>>({});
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
  let unavailable = $derived(Object.keys(cart.items).filter((id) => !loading && !lots[id]));
  let subtotal = $derived(lines.reduce((n, l) => n + l.lot.price * l.quantity, 0));
  /* Même règle que create_web_order : offerte dès le seuil (montant des bouteilles). */
  let freeDelivery = $derived(data.shop.freeDeliveryFrom != null && subtotal >= data.shop.freeDeliveryFrom);
  let fee = $derived(fulfilment === "delivery" && !freeDelivery ? data.shop.deliveryFee : 0);
  let zipOutOfZone = $derived(fulfilment === "delivery" && form.zip_code.trim().length >= 4 && !data.shop.deliveryPostcodes.includes(form.zip_code.trim()));

  onMount(async () => {
    if (!data.shop.open) return;
    cart.load();
    const ids = Object.keys(cart.items);
    const [lotRes, avail] = await Promise.all([
      ids.length
        ? supabase.from("lot").select(`id, price, ${LOT_LABEL_SELECT}`).in("id", ids).is("discontinued_at", null).gt("price", 0)
        : Promise.resolve({ data: [] }),
      fetchAvailability(ids),
    ]);
    if ("error" in lotRes && lotRes.error) loadFailed = true;
    lots = Object.fromEntries(((lotRes.data ?? []) as any[]).map((l) => [l.id, l]));
    availability = avail;
    loading = false;
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = "";
    if (TURNSTILE_ON && !turnstileToken) {
      error = "Merci de confirmer que vous n’êtes pas un robot.";
      return;
    }
    submitting = true;
    try {
      const res = await fetch("/api/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: lines.map((l) => ({ lot_id: l.id, quantity: l.quantity })),
          payment: data.shop.onlinePayment ? "online" : "on_delivery",
          fulfilment,
          ...form,
          age_ok: ageOk,
          terms_ok: termsOk,
          turnstileToken,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.url) throw new Error(body?.message || "La commande n’a pas pu être créée. Merci de réessayer.");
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
     cliquable et le panier est relu (vidé par la confirmation : pas de seconde commande). -->
<svelte:window
  onpageshow={(e) => {
    if (!e.persisted) return;
    submitting = false;
    cart.load(true);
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
          {@const stock = availability?.(line.id)}
          <div class="line">
            <div class="line-text">
              <a class="mz-link" href={lotHref(line.lot)}>{lotLabel(line.lot)}</a>
              <span class="mz-muted">{formatEUR(line.lot.price)} la bouteille</span>
              {#if stock && !stock.in_stock}<span class="warn">Épuisé : retirez-le du panier</span>{/if}
            </div>
            <QtyStepper value={line.quantity} onchange={(q) => cart.set(line.id, q)} size="sm" tone="paper" max={CART_MAX_PER_LOT} />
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
        <fieldset>
          <legend class="mz-eyebrow mz-eyebrow--heading">Remise</legend>
          <label class="choice">
            <input type="radio" name="fulfilment" value="pickup" bind:group={fulfilment} />
            <span><strong>Retrait</strong>{data.shop.pickupAddress ? ` — ${data.shop.pickupAddress}` : ""}<br /><span class="mz-muted">Gratuit, nous vous contactons pour convenir d’un moment.</span></span>
          </label>
          {#if canDeliver}
            <label class="choice">
              <input type="radio" name="fulfilment" value="delivery" bind:group={fulfilment} />
              <span><strong>Livraison à domicile</strong> — {data.shop.deliveryFee > 0 && !freeDelivery ? formatEUR(data.shop.deliveryFee) : "offerte"}<br /><span class="mz-muted">Par nos soins, aux codes postaux {data.shop.deliveryPostcodes.join(", ")}.{#if data.shop.deliveryFee > 0 && data.shop.freeDeliveryFrom != null && !freeDelivery} Offerte dès {formatEUR(data.shop.freeDeliveryFrom)} d’achat.{/if}</span></span>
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
            Paiement à la remise, {PAY_ON_DELIVERY_METHODS}.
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
    grid-template-columns: minmax(0, 1fr) auto 5.5rem;
    gap: 1rem;
    align-items: center;
    padding: 0.8rem 0;
    border-bottom: 1px solid var(--mz-line-soft);
  }

  .line-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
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

  .choice {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    padding: 0.7rem 0;
    line-height: 1.5;
    cursor: pointer;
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
      grid-template-columns: minmax(0, 1fr) auto;
    }

    .line .num {
      grid-column: 2;
    }
  }
</style>
