<script lang="ts">
  import { onMount } from "svelte";
  import RefCrudPage from "#lib/components/manage/RefCrudPage.svelte";
  import { CONTACT_COLUMNS, contactFields } from "#lib/components/manage/refCrud.ts";
  import { fetchCountries } from "#lib/manageData.ts";
  import type { Country } from "#lib/types.ts";

  let countries = $state<Country[]>([]);
  onMount(async () => (countries = await fetchCountries()));
</script>

<svelte:head>
  <title>Fournisseurs - Gestion</title>
</svelte:head>

<RefCrudPage
  title="Fournisseurs"
  table="supplier"
  select="*, country (*)"
  newLabel="Nouveau fournisseur"
  editLabel="Modifier le fournisseur"
  thisLabel="ce fournisseur"
  emptyText="Les domaines et négociants chez qui passer les commandes."
  fields={contactFields(countries)}
  columns={CONTACT_COLUMNS}
/>
