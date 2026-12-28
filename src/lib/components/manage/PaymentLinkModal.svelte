<script lang="ts">
  import Modal from "#lib/ui/Modal.svelte";
  import Button from "#lib/ui/Button.svelte";
  import CopyField from "#lib/ui/CopyField.svelte";
  import { IconMail } from "#lib/ui/icons.ts";
  import { mailtoHref } from "#lib/contact.ts";
  import { formatEUR } from "#lib/format.ts";
  import { ONLINE_PAYMENT_METHODS } from "#lib/paymentMethods.ts";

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
  let email = $derived(sale?.customer?.email?.trim() || "");
  let mailto = $derived(
    email
      ? mailtoHref(email, {
          subject: "Votre commande Mezzaterra",
          body: `Bonjour ${sale.customer?.first_name ?? ""},\n\nVoici le lien pour régler votre commande de ${formatEUR(sale.total_price)} en ligne (${ONLINE_PAYMENT_METHODS}) :\n${url}\n\nMerci et à bientôt !`,
        })
      : "",
  );

  $effect(() => {
    qr = "";
    if (!url) return;
    /* qrcode n'est chargé qu'à l'ouverture ; un QR calculé pour une vente précédente est ignoré. */
    let current = true;
    import("#lib/qr.ts")
      .then(({ qrDataUrl }) => qrDataUrl(url, { size: 480 }))
      .then((d) => current && (qr = d))
      .catch(() => {});
    return () => (current = false);
  });
</script>

<Modal open={!!sale} title="Lien de paiement" maxWidth={520} {onclose}>
  {#if sale}
    <p class="t-caption intro">
      Le client règle {formatEUR(sale.total_price)} en ligne. La vente passe à « Payée » dès le paiement reçu, avec sa facture
      numérotée. Modifiée avant le paiement, la vente affiche son nouveau total ; un paiement commencé à
      l'ancien montant reste « En attente » et vous est signalé par email.
    </p>
    <div class="link-row">
      {#if qr}<img src={qr} alt="QR code du lien de paiement" class="qr" />{/if}
      <div class="link-text">
        <CopyField id="payment-link" label="Lien" value={url} copyLabel="Copier le lien" copiedLabel="Lien copié" />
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
  }

  @media (max-width: 520px) {
    .link-row {
      flex-direction: column;
    }
  }
</style>
