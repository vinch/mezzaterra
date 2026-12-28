<script lang="ts">
  import { tick } from "svelte";
  import { preventDefault } from "#lib/ui/events.ts";
  import { searchAddresses, type AddressSuggestion } from "#lib/address.ts";
  import { dropdown } from "./portal";
  import Spinner from "./Spinner.svelte";

  /**
   * Champ d'adresse avec suggestions OpenStreetMap (Photon) : saisie libre, ↑ ↓ puis Entrée pour
   * choisir une suggestion, Échap ferme. Le champ prend la ligne 1 de l'adresse choisie (adresse
   * complète avec `full`) ; `onpick` la reçoit pour remplir les autres champs (code postal, ville, pays).
   */
  interface Props {
    id: string;
    value?: string;
    describedby?: string;
    invalid?: boolean;
    required?: boolean;
    placeholder?: string;
    /** Adresse complète sur une ligne (« Rue…, 7190 Écaussinnes ») au lieu de la seule ligne 1. */
    full?: boolean;
    onpick?: (address: AddressSuggestion) => void;
  }

  let { id, value = $bindable(""), describedby, invalid = false, required = false, placeholder = "", full = false, onpick }: Props = $props();

  const listId = $derived(`${id}-list`);

  let results = $state<AddressSuggestion[]>([]);
  let open = $state(false);
  let active = $state(-1);
  let loading = $state(false);
  let inputEl = $state<HTMLInputElement | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  /** Annule la recherche prévue ou en cours. */
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
    loading = false;
  }

  $effect(() => cancel);

  async function search() {
    const current = (controller = new AbortController());
    loading = true;
    let found: AddressSuggestion[] = [];
    try {
      found = await searchAddresses(value, current.signal);
    } catch {
      /* Service indisponible : pas de suggestions, le champ reste libre. */
    }
    /* Recherche annulée entre-temps (nouvelle frappe, choix, sortie du champ) : résultat ignoré. */
    if (current.signal.aborted) return;
    loading = false;
    results = found;
    active = -1;
    open = results.length > 0 && document.activeElement === inputEl;
  }

  function onInput() {
    cancel();
    /* Suggestions de la saisie précédente : plus de surlignage, Entrée ne doit pas en choisir une. */
    active = -1;
    timer = setTimeout(search, 250);
  }

  function choose(address: AddressSuggestion) {
    cancel();
    value = full ? address.label : address.line1;
    open = false;
    onpick?.(address);
  }

  function onKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      tick().then(() => document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter" && active >= 0) {
      /* Entrée choisit la suggestion surlignée ; sans suggestion surlignée, elle soumet le formulaire. */
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      open = false;
    }
  }

  function onBlur() {
    setTimeout(() => {
      if (document.activeElement === inputEl) return;
      cancel();
      open = false;
    }, 120);
  }
</script>

<div class="address">
  <input
    bind:this={inputEl}
    {id}
    type="text"
    class="ui-control"
    role="combobox"
    autocomplete="off"
    aria-autocomplete="list"
    aria-expanded={open}
    aria-controls={listId}
    aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
    aria-describedby={describedby}
    aria-invalid={invalid ? "true" : undefined}
    {required}
    {placeholder}
    bind:value
    oninput={onInput}
    onblur={onBlur}
    onkeydown={onKeydown}
  />
  {#if loading}<span class="address-spinner"><Spinner size={16} inline /></span>{/if}
</div>

{#if open && inputEl}
  <ul id={listId} class="ui-listbox" role="listbox" use:dropdown={inputEl}>
    {#each results as address, i (address.label)}
      <li
        id="{id}-opt-{i}"
        role="option"
        aria-selected={i === active}
        class="ui-listbox-opt"
        class:active={i === active}
        onmousedown={preventDefault(() => choose(address))}
        onmouseenter={() => (active = i)}
      >
        <div>{address.line1}<div class="t-muted">{address.place}</div></div>
      </li>
    {/each}
    <li class="address-credit t-caption" role="presentation">© contributeurs OpenStreetMap</li>
  </ul>
{/if}

<style>
  .address {
    position: relative;
    min-width: 0;
    flex: 1;
  }

  .address-spinner {
    position: absolute;
    right: 12px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    pointer-events: none;
  }

  .address-credit {
    padding: 6px 10px 2px;
    text-align: right;
  }
</style>
