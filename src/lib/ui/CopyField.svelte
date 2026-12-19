<script lang="ts">
  import Button from "./Button.svelte";
  import Field from "./Field.svelte";
  import { IconCheck, IconCopy } from "./icons";

  /**
   * Texte à copier (lien, adresse) : champ en lecture seule qui se sélectionne au focus, et bouton Copier.
   * Si le presse-papiers est refusé, le texte est sélectionné pour une copie à la main.
   */
  interface Props {
    id: string;
    label: string;
    value: string;
    copyLabel?: string;
    copiedLabel?: string;
  }

  let { id, label, value, copyLabel = "Copier", copiedLabel = "Copié" }: Props = $props();

  let copied = $state(false);
  let input = $state<HTMLInputElement>();

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      input?.select();
    }
  }
</script>

<div class="copy-field">
  <Field {id} {label}>
    {#snippet children({ describedby })}
      <input bind:this={input} {id} class="ui-control" readonly {value} aria-describedby={describedby} onfocus={(e) => e.currentTarget.select()} />
    {/snippet}
  </Field>
  <Button size="sm" onclick={copy}>
    {#if copied}<IconCheck size={14} strokeWidth={1.75} /> {copiedLabel}{:else}<IconCopy size={14} strokeWidth={1.75} /> {copyLabel}{/if}
  </Button>
</div>

<style>
  .copy-field {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;
    min-width: 0;
  }

  .copy-field :global(.field) {
    width: 100%;
  }
</style>
