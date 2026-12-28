<script module lang="ts">
  import { PUBLIC_TURNSTILE_SITE_KEY } from "$app/env/public";

  /* CAPTCHA Cloudflare Turnstile : actif dès que la clé publique est définie (vérifié côté serveur
     par verifyTurnstile, #lib/server/turnstile.ts). */
  const siteKey = PUBLIC_TURNSTILE_SITE_KEY || "";
  export const TURNSTILE_ON = Boolean(siteKey);

  type Turnstile = {
    render: (el: HTMLElement, opts: Record<string, unknown>) => string;
    reset: (id: string) => void;
    remove: (id: string) => void;
  };

  function turnstile(): Turnstile | undefined {
    return (window as unknown as { turnstile?: Turnstile }).turnstile;
  }

  function loadTurnstile(): Promise<void> {
    if (turnstile()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>("script[data-turnstile]");
      const script = existing ?? document.createElement("script");
      /* Balise en échec, ou vidée par un bloqueur, retirée : le prochain widget la recharge, au lieu de
         l'attendre pour rien. */
      const failed = () => {
        script.remove();
        reject();
      };
      script.addEventListener("load", () => (turnstile() ? resolve() : failed()), { once: true });
      script.addEventListener("error", failed, { once: true });
      if (!existing) {
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.dataset.turnstile = "";
        document.head.appendChild(script);
      }
    });
  }
</script>

<script lang="ts">
  import { onDestroy, onMount } from "svelte";

  interface Props {
    /** Action Turnstile (statistiques Cloudflare) : « contact », « commande »… */
    action: string;
    /** Jeton du défi réussi ; vide tant qu'il n'est pas passé ou après expiration. */
    token?: string;
    /** Le script Cloudflare n'a pas pu se charger. */
    onloaderror?: () => void;
    /** Défi réussi, `token` rempli. */
    ontoken?: () => void;
    /** Défi en échec, ou navigateur refusé par Cloudflare. */
    onfail?: () => void;
    /** N'apparaît que si Cloudflare demande une action au visiteur. */
    discreet?: boolean;
  }

  let { action, token = $bindable(""), onloaderror, ontoken, onfail, discreet = false }: Props = $props();

  let el = $state<HTMLDivElement>();
  let id: string | null = null;
  /** Cloudflare demande une action au visiteur. */
  let asking = $state(false);

  onMount(async () => {
    if (!siteKey) return;
    try {
      await loadTurnstile();
    } catch {
      onloaderror?.();
      return;
    }
    if (!el) return;
    id = turnstile()!.render(el, {
      sitekey: siteKey,
      language: "fr",
      theme: "light",
      appearance: discreet ? "interaction-only" : "always",
      action,
      callback: (t: string) => {
        token = t;
        ontoken?.();
      },
      "before-interactive-callback": () => (asking = true),
      "expired-callback": () => (token = ""),
      "error-callback": failed,
      "unsupported-callback": failed,
    });
  });

  function failed() {
    token = "";
    onfail?.();
  }

  onDestroy(() => {
    if (id && typeof window !== "undefined") turnstile()?.remove(id);
  });

  /** Nouveau défi : un jeton ne sert qu'une fois (après un envoi refusé). */
  export function reset() {
    token = "";
    if (id) turnstile()?.reset(id);
  }
</script>

{#if siteKey}
  <div class={["turnstile", { discreet, asking }]} bind:this={el}></div>
{/if}

<style>
  .turnstile {
    min-height: 65px;
  }

  .turnstile.discreet {
    min-height: 0;
  }

  .turnstile.discreet.asking {
    margin-top: 1rem;
  }
</style>
