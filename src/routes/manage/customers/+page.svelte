<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import RefCrudPage from "#lib/components/manage/RefCrudPage.svelte";
  import { customerDisplayLabel } from "#lib/customerDisplay.ts";
  import { addressFields, COUNTRY_COLUMN } from "#lib/components/manage/refCrud.ts";
  import { fetchCountries } from "#lib/manageData.ts";
  import type { Country } from "#lib/types.ts";

  let countries = $state<Country[]>([]);
  onMount(async () => (countries = await fetchCountries()));
</script>

<svelte:head>
  <title>Clients - Gestion</title>
</svelte:head>

<RefCrudPage
  title="Clients"
  table="customer"
  select="*, country (*)"
  newLabel="Nouveau client"
  editLabel="Modifier le client"
  thisLabel="ce client"
  deleteNote="Ses participations aux dégustations sont supprimées avec lui."
  emptyText="Les clients se créent aussi depuis une vente, une inscription ou une demande « J’en veux »."
  rowLabel={customerDisplayLabel}
  rowHref={(c) => `/manage/customers/${c.id}`}
  editId={page.url.searchParams.get("edit")}
  fields={[
    { key: "first_name", label: "Prénom", required: true },
    { key: "last_name", label: "Nom", required: true },
    ...addressFields(countries),
    { key: "company_name", label: "Entreprise", help: "Client professionnel : nom et TVA figurent sur ses factures." },
    { key: "vat", label: "Numéro de TVA" },
  ]}
  columns={[
    { label: "Nom", value: (c) => `${c.first_name} ${c.last_name}`.trim() },
    { label: "Email", value: (c) => c.email, sort: false },
    { label: "Entreprise", value: (c) => c.company_name },
    { label: "Téléphone", value: (c) => c.phone_number, sort: false },
    { label: "Ville", value: (c) => c.city },
    COUNTRY_COLUMN,
  ]}
/>
