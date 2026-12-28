<script lang="ts">
  import { page } from "$app/state";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import Card from "#lib/ui/Card.svelte";
  import CopyField from "#lib/ui/CopyField.svelte";
  import Spinner from "#lib/ui/Spinner.svelte";
  import { MCP_PATH, MCP_TOOLS, REPEAT_MINUTES, UNDO_HOURS } from "#lib/mcp.ts";

  /**
   * Mode d'emploi de l'assistant IA (serveur MCP de la gestion) : installation dans Claude et ChatGPT,
   * outils. Les outils listés sont ceux que le serveur annonce (même source : #lib/mcp.ts).
   */

  const url = `${page.url.origin}${MCP_PATH}`;
  const tools = Object.entries(MCP_TOOLS);
  const ACCESS_LABELS = { read: "Lecture", write: "Écriture", delete: "Annulation" } as const;

  /* Serveur OAuth de Supabase activé ? Le site relaie ses métadonnées, en 502 tant qu'il est désactivé. */
  const oauthCheck = fetch("/.well-known/oauth-authorization-server").then((res) => res.ok);
</script>

<svelte:head>
  <title>Assistant IA</title>
</svelte:head>

<ManagePageShell title="Assistant IA" subtitle="Gérer le stock, les clients et les ventes en parlant à Claude ou à ChatGPT">
  <div class="stack">
    <Card title="Adresse du serveur" subtitle="À coller dans Claude ou ChatGPT, une fois par personne.">
      {#await oauthCheck}
        <Spinner />
      {:then enabled}
        {#if enabled}
          <p class="success-message">Connexion activée côté Supabase : le connecteur peut être ajouté.</p>
        {:else}
          <p class="warning-message">
            La connexion n’est pas encore activée côté Supabase : voir « Mise en place technique » plus bas avant
            d’ajouter le connecteur.
          </p>
        {/if}
      {/await}
      <div class="url-row">
        <CopyField id="mcp-url" label="Adresse du serveur MCP" value={url} copiedLabel="Copiée" />
      </div>
      <p class="t-muted">
        Seuls les comptes admin de la gestion peuvent se connecter. À la connexion, la gestion s’ouvre : connectez-vous
        avec votre compte habituel, vérifiez le domaine indiqué (claude.ai ou chatgpt.com), puis <strong>Autoriser</strong>.
      </p>
    </Card>

    <Card title="Dans Claude" subtitle="Sur claude.ai ; le connecteur suit ensuite dans l’app mobile.">
      <ol class="steps">
        <li>
          <a href="https://claude.ai/settings/connectors" target="_blank" rel="noopener">Réglages → Connecteurs</a> →
          <strong>Ajouter un connecteur personnalisé</strong>.
        </li>
        <li>Nom : Mezzaterra ; adresse : celle ci-dessus. <strong>Ajouter</strong>.</li>
        <li><strong>Se connecter</strong> sur le connecteur, puis autoriser dans la gestion.</li>
        <li>
          Dans une conversation, ordinateur ou téléphone : bouton des outils → activer Mezzaterra. Ensuite, écrire ou
          parler.
        </li>
      </ol>
      <p class="t-muted">Pour retirer l’accès : Réglages → Connecteurs → Mezzaterra → Déconnecter.</p>
    </Card>

    <Card title="Dans ChatGPT" subtitle="Sur chatgpt.com, depuis un ordinateur.">
      <ol class="steps">
        <li>
          Ouvrir <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener">Plugins</a> → bouton
          <strong>+</strong> → <strong>Add custom MCP server</strong>.
        </li>
        <li>Nom : Mezzaterra ; <strong>Server URL</strong> : l’adresse ci-dessus ; authentification : <strong>OAuth</strong>.</li>
        <li>
          Accepter l’avertissement (<em>I understand and want to continue</em>), puis <strong>Create as a plugin</strong>.
          Se connecter et autoriser dans la gestion.
        </li>
        <li>Dans une conversation, choisir le plugin Mezzaterra, puis demander. ChatGPT fait confirmer chaque écriture.</li>
      </ol>
      <p class="t-muted">
        OpenAI réserve les serveurs MCP personnalisés à certains abonnements et, dans un espace d’équipe, à
        l’autorisation d’un administrateur. L’usage depuis l’app mobile et en mode vocal n’est pas garanti par
        OpenAI : à vérifier sur votre compte.
      </p>
    </Card>

    <p class="t-muted">
      Parler plutôt qu’écrire : le micro du clavier du téléphone (dictée) marche dans les deux apps. Le mode vocal de
      chaque app n’utilise pas toujours les connecteurs ; s’il ne trouve pas Mezzaterra, passer par la dictée.
    </p>

    <Card title="Ce qu’on peut demander" subtitle="Les outils de l’assistant, avec une phrase à dire pour chacun.">
      <ul class="tools">
        {#each tools as [name, tool]}
          <li>
            <p>
              <strong>{tool.title}</strong>
              <span class="t-caption">{ACCESS_LABELS[tool.access]} · <code>{name}</code></span>
            </p>
            <p>{tool.summary}</p>
            <p class="t-muted example">« {tool.example} »</p>
          </li>
        {/each}
      </ul>
    </Card>

    <Card title="Garde-fous">
      <ul class="rules">
        <li>
          Un nom mal compris ne touche jamais au mauvais lot : l’assistant cherche d’abord, et <strong>demande lequel</strong>
          si plusieurs lots ou clients correspondent (autre année, autre contenant, homonyme).
        </li>
        <li>Après chaque écriture, l’assistant répète ce qui a été enregistré et le nouveau stock.</li>
        <li>Une erreur de stock s’annule pendant {UNDO_HOURS} h (« annule ») ; au-delà, depuis la fiche de stock du lot.</li>
        <li>
          La même opération redemandée dans les {REPEAT_MINUTES} minutes (réseau coupé, phrase répétée) n’est pas enregistrée
          deux fois : l’assistant demande confirmation.
        </li>
        <li>
          Une vente reste <strong>En attente</strong> et ne dépasse pas le stock. On la passe à « Payée » dans
          <a href="/manage/sales">Ventes</a> : le stock sort et la facture est numérotée.
        </li>
      </ul>
    </Card>

    <Card title="Mise en place technique" subtitle="Une fois pour tout le projet, dans le tableau de bord Supabase.">
      <ol class="steps">
        <li>
          Authentication → <strong>JWT Keys</strong> : passer à des clés de signature asymétriques (ES256), exigées par le
          serveur OAuth. Les clés actuelles du site restent valables.
        </li>
        <li>
          Authentication → <strong>OAuth Server</strong> : activer ; chemin d’autorisation
          <code>/manage/oauth/consent</code> ; enregistrement dynamique des clients activé.
        </li>
        <li>Authentication → URL Configuration : la Site URL doit être le domaine du site.</li>
      </ol>
    </Card>
  </div>
</ManagePageShell>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .steps,
  .rules {
    margin: 12px 0;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .url-row {
    margin: 8px 0 12px;
    max-width: 560px;
  }

  .tools {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .tools li {
    padding: 12px 0;
    border-top: 1px solid var(--border-soft);
  }

  .tools li:first-child {
    border-top: none;
    padding-top: 0;
  }

  .tools p {
    margin: 2px 0;
  }

  .tools .t-caption {
    margin-left: 6px;
  }

  .example {
    font-style: italic;
  }
</style>
