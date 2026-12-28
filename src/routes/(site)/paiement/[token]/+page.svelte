<script lang="ts">
  import { page } from "$app/state";
  import { formatEUR } from "#lib/format.ts";
  import { ONLINE_PAYMENT_METHODS } from "#lib/paymentMethods.ts";
  import type { ActionData, PageData } from "./$types";

  let { data, form }: { data: PageData; form: ActionData } = $props();

  /* Retour de Stripe après paiement : le webhook peut arriver quelques secondes après le client. */
  let returned = $derived(page.url.searchParams.get("retour") === "ok");
  let paid = $derived(data.paid || (returned && data.payable));
  /* Envoi classique (sans enhance) : la redirection vers Stripe est une navigation complète. */
  let submitting = $state(false);
</script>

<!-- Retour arrière depuis Stripe : la page revient du cache, le bouton doit redevenir cliquable. -->
<svelte:window onpageshow={(e) => e.persisted && (submitting = false)} />

<svelte:head>
  <title>Paiement — Mezzaterra</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="mz-container mz-section wrap">
  <div class="mz-card box">
    <p class="mz-eyebrow">Commande du {data.date}</p>
    <h1 class="mz-display mz-h2">{data.firstName ? `Bonjour ${data.firstName}` : "Votre commande"}</h1>

    <table class="lines">
      <caption class="sr-only">Articles de la commande</caption>
      <tbody>
        {#each data.lines as line}
          <tr>
            <td class="qty">{line.quantity} ×</td>
            <td>{line.label}</td>
            <td class="num">{formatEUR(line.total)}</td>
          </tr>
        {/each}
        {#if data.globalDiscount > 0}
          <tr>
            <td></td>
            <td class="mz-muted">Remise</td>
            <td class="num mz-muted">−{formatEUR(data.globalDiscount)}</td>
          </tr>
        {/if}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colspan="2">Total</th>
          <td class="num total">{formatEUR(data.total)}</td>
        </tr>
      </tfoot>
    </table>

    {#if paid}
      <p class="done" role="status">Paiement reçu, merci ! Nous revenons vers vous pour le retrait ou la livraison de votre commande.</p>
    {:else if data.received > 0 && !data.payable}
      <p class="mz-muted">Un paiement de {formatEUR(data.received)} a bien été reçu pour cette commande. Nous revenons vers vous pour la suite.</p>
    {:else if data.status === "cancelled"}
      <p class="mz-muted">Cette commande a été annulée : il n’y a rien à payer.</p>
    {:else if data.payable}
      <form method="POST" onsubmit={() => (submitting = true)}>
        <button class="mz-btn mz-btn--block" type="submit" disabled={submitting}>
          {submitting ? "Ouverture du paiement…" : `Payer ${formatEUR(data.total)}`}
        </button>
      </form>
      <p class="mz-muted note">Paiement sécurisé par Stripe : {ONLINE_PAYMENT_METHODS}.</p>
    {:else}
      <p class="mz-muted">Cette commande ne se règle pas en ligne : <a class="mz-link" href="/contact">contactez-nous</a>.</p>
    {/if}
    {#if form?.message}<p class="mz-feedback mz-feedback--error" role="alert">{form.message}</p>{/if}
  </div>
</div>

<style>
  .wrap {
    display: flex;
    justify-content: center;
  }

  .box {
    width: 100%;
    max-width: 34rem;
    padding: 2rem;
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .box p,
  .box form {
    margin: 0;
  }

  .lines {
    width: 100%;
    border-collapse: collapse;
  }

  .lines td,
  .lines th {
    padding: 0.55rem 0;
    border-bottom: 1px solid var(--mz-line-soft);
    vertical-align: top;
    text-align: left;
    font-weight: 400;
  }

  .lines .qty {
    width: 3rem;
    color: var(--mz-muted);
    white-space: nowrap;
  }

  .lines .num {
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .lines tfoot th,
  .lines tfoot td {
    border-bottom: none;
    padding-top: 0.9rem;
    font-weight: 600;
  }

  .lines .total {
    font-family: var(--mz-font-display);
    font-size: 1.4rem;
    color: var(--mz-teal);
  }

  .done {
    color: var(--mz-success);
    line-height: 1.6;
  }

  .note {
    font-size: 0.88rem;
  }
</style>
