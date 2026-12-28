<script lang="ts">
  import { onMount } from "svelte";
  import { confirmOrder } from "#lib/orderAttempt.ts";
  import { PAY_ON_DELIVERY_METHODS } from "#lib/paymentMethods.ts";
  import { contactHref } from "#lib/contact.ts";
  import { formatEUR } from "#lib/format.ts";

  let { data } = $props();
  let order = $derived(data.order);

  let failed = $derived(order.state === "expired" || order.state === "cancelled");

  /* Arrivé ici depuis Stripe ou le panier : la commande est passée, le panier est vidé. Rouverte plus tard,
     la page ne touche pas au panier en cours. */
  onMount(() => confirmOrder(order.id, !failed));
</script>

<svelte:head>
  <title>Commande — Mezzaterra</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="mz-container mz-section wrap">
  <div class="mz-card box">
    {#if order.state === "expired"}
      <h1 class="mz-display mz-h2">Paiement non abouti</h1>
      <p>Cette commande n’a pas été payée. Vous pouvez la refaire depuis <a class="mz-link" href="/vins">la cave</a>.</p>
    {:else if order.state === "cancelled"}
      <h1 class="mz-display mz-h2">Commande annulée</h1>
      <p>
        Cette commande de {formatEUR(order.total)} a été annulée : il n’y a rien à payer. Une question ?
        <a class="mz-link" href={contactHref("commande")}>Écrivez-nous</a>.
      </p>
    {:else}
      <p class="mz-eyebrow">Commande {order.state === "paid" ? "confirmée" : "reçue"}</p>
      <h1 class="mz-display mz-h2">Merci, {order.first_name} !</h1>
      {#if order.state === "to_pay"}
        <p>
          Votre commande de <strong>{formatEUR(order.total)}</strong> est enregistrée. Vous la réglez à la réception,
          {PAY_ON_DELIVERY_METHODS}.
        </p>
      {:else if !order.online}
        <p>Votre commande de <strong>{formatEUR(order.total)}</strong> est réglée.</p>
      {:else}
        <p>
          Votre paiement de <strong>{formatEUR(order.total)}</strong> est {order.state === "paid" ? "confirmé" : "en cours de confirmation"}.
          Vous recevez un reçu par email.
        </p>
      {/if}
      <p>
        {#if order.handover === "done"}
          Elle vous a été remise.
        {:else if order.handover === "unknown"}
          {order.fulfilment === "delivery" ? `Livraison à ${order.zip_code} ${order.city}.` : "Retrait sur place."}
        {:else if order.fulfilment === "delivery"}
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
