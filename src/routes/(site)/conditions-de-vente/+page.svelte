<script lang="ts">
  import { CONTACT_EMAIL } from "$lib/contact";
  import { ONLINE_PAYMENT_METHODS, PAY_ON_DELIVERY_METHODS } from "$lib/paymentMethods";

  /*
   * BROUILLON à faire relire avant d'ouvrir la vente en ligne : les [crochets] sont à compléter
   * (identité de l'entreprise) et le tout à valider (licence, accises, rétractation).
   */
</script>

<svelte:head>
  <title>Conditions de vente — Mezzaterra</title>
  <!-- Brouillon à compléter (identité du vendeur) : pas d'indexation avant sa relecture. -->
  <meta name="robots" content="noindex" />
</svelte:head>

<article class="mz-container mz-section legal">
  <h1 class="mz-display mz-h2">Conditions de vente</h1>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Vendeur</h2>
  <p>Mezzaterra, activité de Gianni [nom de famille], indépendant en personne physique, [adresse], numéro d’entreprise [BCE]. Contact : <a class="mz-link" href="mailto:{CONTACT_EMAIL}">{CONTACT_EMAIL}</a>.</p>
  <p>Régime particulier de franchise des petites entreprises : nos prix sont des prix finaux, sans TVA.</p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Âge</h2>
  <p>La vente de boissons alcoolisées est réservée aux personnes de 16 ans ou plus. Nous pouvons demander une preuve d’âge à la réception de la commande et la refuser à défaut.</p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Commande et paiement</h2>
  <p>
    Les prix sont ceux affichés au moment de la commande, en euros. Selon ce que propose le panier, la commande se paie en ligne
    ({ONLINE_PAYMENT_METHODS}, via Stripe ; vous recevez un reçu par email) ou à la réception (retrait ou livraison),
    {PAY_ON_DELIVERY_METHODS}.
    Elle est ferme une fois validée.
  </p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Retrait et livraison</h2>
  <p>
    Nous vendons en Belgique uniquement. La commande se retire gratuitement, ou se livre à domicile par nos soins dans les codes
    postaux proposés, aux frais indiqués dans le panier (livraison offerte au-delà du montant indiqué). Nous vous contactons après la
    commande pour convenir du moment et, pour un retrait, du lieu.
  </p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Droit de rétractation</h2>
  <p>
    Vous disposez de 14 jours après la réception de votre commande pour vous rétracter, sans justification, en nous écrivant. Les
    bouteilles sont à nous rendre non ouvertes, dans leur état d’origine ; nous vous remboursons dans les 14 jours suivant leur retour,
    par le moyen de paiement utilisé.
  </p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Produit endommagé ou erreur</h2>
  <p>Une bouteille cassée ou une erreur de commande ? Écrivez-nous dans les 7 jours avec une photo : nous la remplaçons ou la remboursons.</p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Données personnelles</h2>
  <p>
    Vos coordonnées servent à traiter votre commande et à vous contacter pour son retrait ou sa livraison. Un paiement en ligne est traité par Stripe ;
    nous ne voyons jamais vos données de carte. Vous pouvez demander l’accès à vos données ou leur suppression à {CONTACT_EMAIL}.
  </p>

  <h2 class="mz-eyebrow mz-eyebrow--heading">Litiges</h2>
  <p>Droit belge. En cas de différend, écrivez-nous d’abord ; à défaut d’accord, vous pouvez vous adresser au Service de médiation pour le consommateur.</p>
</article>

<style>
  .legal {
    max-width: 46rem;
  }

  .legal h1 {
    margin-bottom: 1.5rem;
  }

  .legal h2 {
    margin-top: 1.75rem;
  }

  .legal p {
    line-height: 1.7;
    margin: 0 0 0.75rem;
  }
</style>
