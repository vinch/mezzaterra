<script lang="ts">
  import Modal from "$lib/ui/Modal.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Field from "$lib/ui/Field.svelte";
  import { IconCheck, IconCopy, IconMail } from "$lib/ui/icons";
  import { mailtoHref } from "$lib/contact";
  import { formatEUR } from "$lib/format";

  /**
   * Lien de paiement en ligne d'une vente (/paiement/<payment_token>) : à copier, à envoyer par email
   * ou à faire scanner (QR). Le client paie chez Stripe ; le webhook passe la vente à « Payée ».
   */
  interface Props {
    /** Vente à payer (avec `payment_token`, `total_price` et `customer`), ou null : modale fermée. */
    sale: any;
    onclose: () => void;
  }

  let { sale, onclose }: Props = $props();

  let url = $derived(sale ? `${window.location.origin}/paiement/${sale.payment_token}` : "");
  let qr = $state("");
  let copied = $state(false);
  let email = $derived(sale?.customer?.email?.trim() || "");
  let mailto = $derived(
    email
      ? mailtoHref(email, {
          subject: "Votre commande Mezzaterra",
          body: `Bonjour ${sale.customer?.first_name ?? ""},\n\nVoici le lien pour régler votre commande de ${formatEUR(sale.total_price)} en ligne (Bancontact, carte, Apple Pay ou Google Pay) :\n${url}\n\nMerci et à bientôt !`,
        })
      : "",
  );

  $effect(() => {
    qr = "";
    /* qrcode n'est chargé qu'à l'ouverture de la modale. */
    if (url) import("$lib/qr").then(({ qrDataUrl }) => qrDataUrl(url, { size: 480 })).then((d) => (qr = d));
  });

  async function copy() {
    await navigator.clipboard.writeText(url);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<Modal open={!!sale} title="Lien de paiement" maxWidth={520} {onclose}>
  {#if sale}
    <p class="t-caption intro">
      Le client règle {formatEUR(sale.total_price)} en ligne. La vente passe à « Payée » dès le paiement reçu, avec sa facture
      numérotée. Si vous la modifiez entre-temps, le lien suit le nouveau total.
    </p>
    <div class="link-row">
      {#if qr}<img src={qr} alt="QR code du lien de paiement" class="qr" />{/if}
      <div class="link-text">
        <Field id="payment-link" label="Lien">
          {#snippet children({ describedby })}
            <input id="payment-link" class="ui-control" readonly value={url} aria-describedby={describedby} onfocus={(e) => e.currentTarget.select()} />
          {/snippet}
        </Field>
        <Button size="sm" onclick={copy}>
          {#if copied}<IconCheck size={14} strokeWidth={1.75} /> Lien copié{:else}<IconCopy size={14} strokeWidth={1.75} /> Copier le lien{/if}
        </Button>
      </div>
    </div>
  {/if}
  {#snippet footer()}
    {#if mailto}
      <Button href={mailto}><IconMail size={16} strokeWidth={1.75} /> Envoyer par email</Button>
    {/if}
    <Button variant="primary" onclick={onclose}>Fermer</Button>
  {/snippet}
</Modal>

<style>
  .intro {
    margin: 0 0 16px;
  }

  .link-row {
    display: flex;
    gap: 16px;
    align-items: flex-start;
  }

  .qr {
    width: 140px;
    height: 140px;
    flex: none;
    image-rendering: pixelated;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--control-bg);
  }

  .link-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;
  }

  .link-text :global(.field) {
    width: 100%;
  }

  @media (max-width: 520px) {
    .link-row {
      flex-direction: column;
    }
  }
</style>
