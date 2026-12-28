<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import type { OAuthAuthorizationDetails } from "@supabase/supabase-js";
  import { supabase } from "#lib/supabase.ts";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import Card from "#lib/ui/Card.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Spinner from "#lib/ui/Spinner.svelte";

  /**
   * Consentement OAuth (Supabase Auth, chemin d'autorisation /manage/oauth/consent) : un client MCP,
   * Claude ou ChatGPT par exemple, demande à agir au nom de l'admin connecté. La gestion a déjà exigé la
   * connexion et le statut d'admin ; Supabase renvoie ensuite le navigateur vers le client.
   */

  /*
   * Le nom du client est choisi librement à son enregistrement (enregistrement dynamique) : seul le
   * domaine de retour dit qui recevra l'accès. Claude revient sur claude.ai ou claude.com, ChatGPT sur
   * chatgpt.com, Claude Code sur localhost.
   */
  const TRUSTED_HOSTS = ["claude.ai", "claude.com", "chatgpt.com", "localhost", "127.0.0.1"];

  function redirectHost(uri: string): string {
    try {
      return new URL(uri).hostname;
    } catch {
      return uri;
    }
  }

  function isTrusted(host: string): boolean {
    return TRUSTED_HOSTS.some((t) => host === t || host.endsWith(`.${t}`));
  }

  const authorizationId = page.url.searchParams.get("authorization_id") ?? "";
  let details = $state<OAuthAuthorizationDetails | null>(null);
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
    {const host = $derived(redirectHost(details.redirect_uri))}
    <Card title={details.client.name}>
      <p>
        <strong>{details.client.name}</strong> demande à accéder à la gestion de Mezzaterra avec le compte
        <strong>{details.user.email}</strong>. L’accès sera envoyé à <strong>{host}</strong>.
      </p>
      {#if !isTrusted(host)}
        <p class="warning-message">
          {host} n’est ni Claude ni ChatGPT. N’autorisez que si vous avez lancé vous-même cette connexion
          depuis une application que vous connaissez.
        </p>
      {/if}
      <p class="t-muted">
        Elle aura les mêmes droits que vous dans la gestion : consulter et modifier les produits, le stock, les
        clients et les ventes. <strong>N’autorisez que si vous venez de lancer vous-même cette connexion</strong>
        (« Se connecter » dans Claude ou ChatGPT) : un lien reçu par email ou message peut venir du connecteur
        de quelqu’un d’autre.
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
