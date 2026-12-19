<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import { supabase } from "$lib/supabase";
  import ManagePageShell from "$lib/components/manage/ManagePageShell.svelte";
  import Card from "$lib/ui/Card.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Spinner from "$lib/ui/Spinner.svelte";

  /**
   * Consentement OAuth (Supabase Auth, chemin d'autorisation /manage/oauth/consent) : un client MCP,
   * l'app Claude par exemple, demande à agir au nom de l'admin connecté. La gestion a déjà exigé la
   * connexion et le statut d'admin ; Supabase renvoie ensuite le navigateur vers le client.
   */

  type Details = { client: { name: string; uri: string }; user: { email: string } };

  const authorizationId = $page.url.searchParams.get("authorization_id") ?? "";
  let details = $state<Details | null>(null);
  let error = $state("");
  let busy = $state(false);

  onMount(async () => {
    if (!authorizationId) {
      error = "Lien d’autorisation incomplet : relancez la connexion depuis l’application.";
      return;
    }
    const { data, error: detailsError } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
    if (detailsError || !data) {
      error = detailsError?.message || "Demande d’autorisation introuvable ou expirée.";
    } else if ("redirect_url" in data) {
      /* Déjà autorisé : Supabase renvoie directement vers le client. */
      window.location.href = data.redirect_url;
    } else {
      details = data;
    }
  });

  async function decide(approve: boolean) {
    busy = true;
    /* Supabase redirige le navigateur vers le client (code d'autorisation ou refus). */
    const { error: decisionError } = approve
      ? await supabase.auth.oauth.approveAuthorization(authorizationId)
      : await supabase.auth.oauth.denyAuthorization(authorizationId);
    if (decisionError) {
      error = decisionError.message;
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Autoriser l’accès</title>
</svelte:head>

<ManagePageShell title="Autoriser l’accès" subtitle="Connexion d’une application à la gestion">
  {#if error}
    <p class="error-message">{error}</p>
  {:else if !details}
    <Spinner />
  {:else}
    <Card title={details.client.name}>
      <p>
        <strong>{details.client.name}</strong> demande à accéder à la gestion de Mezzaterra avec le compte
        <strong>{details.user.email}</strong>.
      </p>
      <p class="t-muted">
        Elle pourra consulter les produits, le stock et les clients, enregistrer des mouvements de stock, créer des
        clients et des ventes, avec les mêmes droits que vous.
      </p>
      <div class="actions">
        <Button onclick={() => decide(false)} disabled={busy}>Refuser</Button>
        <Button variant="primary" onclick={() => decide(true)} disabled={busy}>Autoriser</Button>
      </div>
    </Card>
  {/if}
</ManagePageShell>

<style>
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
</style>
