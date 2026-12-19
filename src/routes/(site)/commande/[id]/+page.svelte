<script lang="ts">
  import { onMount } from "svelte";
  import { cart } from "$lib/cart.svelte";
  import { PAY_ON_DELIVERY_METHODS, paidOnReceptionWhen } from "$lib/paymentMethods";
  import { formatEUR } from "$lib/format";

  let { data } = $props();
  let order = $derived(data.order);

  /* Arrivé ici depuis Stripe ou le panier : la commande est passée, le panier est vidé. */
  onMount(() => {
    cart.clear();
  });
</script>

<svelte:head>
  <title>Commande — Mezzaterra</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="mz-container mz-section wrap">
  <div class="mz-card box">
    {#if order.status === "expired"}
      <h1 class="mz-display mz-h2">Paiement non abouti</h1>
      <p>Cette commande n’a pas été payée. Vous pouvez la refaire depuis <a class="mz-link" href="/vins">la cave</a>.</p>
    {:else}
      <p class="mz-eyebrow">Commande {order.status === "paid" ? "confirmée" : "reçue"}</p>
      <h1 class="mz-display mz-h2">Merci, {order.first_name} !</h1>
      {#if order.status === "placed"}
        <p>
          Votre commande de <strong>{formatEUR(order.total)}</strong> est enregistrée. Vous la réglez {paidOnReceptionWhen(order.fulfilment)},
          {PAY_ON_DELIVERY_METHODS}.
        </p>
      {:else}
        <p>
          Votre paiement de <strong>{formatEUR(order.total)}</strong> est {order.status === "paid" ? "confirmé" : "en cours de confirmation"}.
          Vous recevez un reçu par email.
        </p>
      {/if}
      <p>
        {#if order.fulfilment === "delivery"}
          Nous vous livrons à {order.zip_code} {order.city} et vous appelons pour convenir du moment.
        {:else}
          Nous vous contactons pour convenir du moment du retrait.
        {/if}
      </p>
      <a class="mz-btn mz-btn--ghost" href="/vins">Retour à la cave</a>
    {/if}
  </div>
</div>

<style>
  .wrap {
    display: flex;
    justify-content: center;
  }

  .box {
    max-width: 34rem;
    padding: 2rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    align-items: flex-start;
  }

  .box p {
    margin: 0;
    line-height: 1.6;
  }
</style>
