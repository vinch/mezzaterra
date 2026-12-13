<script lang="ts">
  import { onMount } from "svelte";
  import { errorMessage } from "$lib/async";
  import { supabase } from "$lib/supabase";
  import { formatDate, formatEUR, toNumber } from "$lib/format";
  import ManagePageShell from "$lib/components/manage/ManagePageShell.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Card from "$lib/ui/Card.svelte";
  import StatusBadge from "$lib/ui/StatusBadge.svelte";
  import ConfirmDialog from "$lib/ui/ConfirmDialog.svelte";
  import DataTable from "$lib/ui/DataTable.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Field from "$lib/ui/Field.svelte";
  import Spinner from "$lib/ui/Spinner.svelte";
  import { IconExternal } from "$lib/ui/icons";
  import type { Tables } from "$lib/database.types";

  /**
   * Boutique en ligne : l'interrupteur qui l'ouvre au public, le lien d'aperçu pour la tester avant,
   * les réglages de remise (retrait, livraison) et les dernières commandes passées sur le site.
   */
  type Setting = Tables<"shop_setting">;
  type WebOrder = Pick<Tables<"web_order">, "id" | "created_at" | "status" | "expires_at" | "fulfilment" | "total" | "first_name" | "last_name" | "preview" | "sale_id">;

  let loading = $state(true);
  let error = $state("");
  let success = $state("");
  let setting = $state<Setting | null>(null);
  let orders = $state.raw<WebOrder[]>([]);
  let form = $state({ pickup_address: "", delivery_fee: "", delivery_postcodes: "" });
  let saving = $state(false);
  let confirmOpen = $state(false);

  let previewHref = $derived(setting ? `/apercu-boutique?t=${setting.preview_token}` : "");

  onMount(async () => {
    try {
      const [s, o] = await Promise.all([
        supabase.from("shop_setting").select("*").maybeSingle(),
        supabase
          .from("web_order")
          .select("id, created_at, status, expires_at, fulfilment, total, first_name, last_name, preview, sale_id")
          .order("created_at", { ascending: false })
          .limit(50),
      ]);
      if (s.error || !s.data) throw new Error(s.error?.message ?? "Réglages de la boutique introuvables (migration appliquée ?)");
      if (o.error) throw new Error(o.error.message);
      setting = s.data;
      orders = o.data ?? [];
      form = {
        pickup_address: s.data.pickup_address ?? "",
        delivery_fee: String(s.data.delivery_fee ?? 0),
        delivery_postcodes: (s.data.delivery_postcodes ?? []).join(", "),
      };
    } catch (e) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
  });

  async function update(patch: Partial<Setting>) {
    const { data, error: e } = await supabase
      .from("shop_setting")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", true)
      .select("*")
      .single();
    if (e) throw new Error(e.message);
    setting = data;
  }

  async function toggle() {
    error = success = "";
    try {
      await update({ enabled: !setting!.enabled });
      success = setting!.enabled ? "La vente en ligne est ouverte." : "La vente en ligne est fermée.";
    } catch (e) {
      error = errorMessage(e);
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    error = success = "";
    const fee = toNumber(form.delivery_fee);
    if (fee < 0) {
      error = "Les frais de livraison ne peuvent pas être négatifs.";
      return;
    }
    saving = true;
    try {
      await update({
        pickup_address: form.pickup_address.trim() || null,
        delivery_fee: fee,
        delivery_postcodes: [...new Set(form.delivery_postcodes.split(/[\s,;]+/).map((z) => z.trim()).filter(Boolean))],
      });
      form.delivery_postcodes = setting!.delivery_postcodes.join(", ");
      success = "Réglages enregistrés.";
    } catch (err) {
      error = errorMessage(err);
    } finally {
      saving = false;
    }
  }

  function orderStatus(o: WebOrder): string {
    return o.status === "open" && new Date(o.expires_at) <= new Date() ? "expired" : o.status;
  }
</script>

<ManagePageShell title="Boutique en ligne" subtitle="Vente sur le site avec paiement Stripe : ouverture, remise et commandes">
  {#if loading}
    <Spinner />
  {:else}
    {#if error}<div class="error-message" role="alert">{error}</div>{/if}
    {#if success}<div class="success-message" role="status">{success}</div>{/if}
    {#if setting}
      <div class="cards">
        <Card title="Vente en ligne" subtitle={setting.enabled ? "Ouverte : les visiteurs peuvent commander et payer." : "Fermée : le site propose « Commander » vers le formulaire de contact."}>
          <div class="ui-row-actions">
            <Button variant={setting.enabled ? "secondary" : "primary"} onclick={() => (confirmOpen = true)}>
              {setting.enabled ? "Fermer la vente en ligne" : "Ouvrir la vente en ligne"}
            </Button>
            {#if !setting.enabled}
              <Button href={previewHref} target="_blank"><IconExternal size={16} strokeWidth={1.75} /> Tester la boutique (aperçu)</Button>
            {/if}
          </div>
          {#if !setting.enabled}
            <p class="t-caption hint">
              L’aperçu ouvre la boutique pour votre navigateur seulement (30 jours). Une commande passée en aperçu est réelle : elle est
              payée, crée une vente et sort le stock ; elle est marquée « aperçu ».
            </p>
          {/if}
        </Card>

        <Card title="Remise">
          <form class="ui-grid-2" onsubmit={save}>
            <div class="wide">
              <Field id="shop-pickup" label="Adresse de retrait" help="Affichée dans le panier pour le retrait (gratuit).">
                {#snippet children({ describedby })}
                  <input id="shop-pickup" class="ui-control" aria-describedby={describedby} bind:value={form.pickup_address} placeholder="Rue…, 7190 Écaussinnes" />
                {/snippet}
              </Field>
            </div>
            <Field id="shop-fee" label="Frais de livraison (€)" help="0 : livraison offerte.">
              {#snippet children({ describedby })}
                <input id="shop-fee" class="ui-control" inputmode="decimal" aria-describedby={describedby} bind:value={form.delivery_fee} />
              {/snippet}
            </Field>
            <Field id="shop-postcodes" label="Codes postaux livrés" help="Séparés par des virgules. Vide : retrait seulement.">
              {#snippet children({ describedby })}
                <input id="shop-postcodes" class="ui-control" aria-describedby={describedby} bind:value={form.delivery_postcodes} placeholder="7190, 7191, 7090" />
              {/snippet}
            </Field>
            <div class="wide ui-row-actions">
              <Button variant="primary" type="submit" disabled={saving}>Enregistrer</Button>
            </div>
          </form>
        </Card>

        <Card title="Commandes en ligne" subtitle="Les 50 dernières ; une commande payée devient une vente.">
          {#if !orders.length}
            <EmptyState title="Aucune commande en ligne" compact />
          {:else}
            <DataTable caption="Commandes en ligne">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Client</th>
                  <th scope="col">Remise</th>
                  <th scope="col">Statut</th>
                  <th scope="col" class="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {#each orders as o (o.id)}
                  <tr>
                    <td>{formatDate(o.created_at)}</td>
                    <td>{o.first_name} {o.last_name}{#if o.preview}<span class="t-muted"> · aperçu</span>{/if}</td>
                    <td>{o.fulfilment === "delivery" ? "Livraison" : "Retrait"}</td>
                    <td>
                      {#if o.sale_id}<a href="/manage/sales?facture={o.sale_id}" aria-label="Voir la vente"><StatusBadge kind="web_order" status={orderStatus(o)} /></a>
                      {:else}<StatusBadge kind="web_order" status={orderStatus(o)} />{/if}
                    </td>
                    <td class="num">{formatEUR(o.total)}</td>
                  </tr>
                {/each}
              </tbody>
            </DataTable>
          {/if}
        </Card>
      </div>

      <ConfirmDialog
        bind:open={confirmOpen}
        tone="primary"
        title={setting.enabled ? "Fermer la vente en ligne ?" : "Ouvrir la vente en ligne ?"}
        message={setting.enabled
          ? "Le panier disparaît du site ; les paiements déjà commencés vont au bout."
          : "Tous les visiteurs pourront commander et payer sur le site. Vérifiez avant les conditions de vente, les prix et la zone de livraison."}
        confirmLabel={setting.enabled ? "Oui, fermer" : "Oui, ouvrir"}
        action={toggle}
      />
    {/if}
  {/if}
</ManagePageShell>

<style>
  .cards {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .hint {
    margin: 12px 0 0;
  }
</style>
