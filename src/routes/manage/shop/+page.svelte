<script lang="ts">
  import { onMount } from "svelte";
  import { errorMessage } from "#lib/async.ts";
  import { supabase } from "#lib/supabase.ts";
  import { formatDate, formatEUR, toNumber } from "#lib/format.ts";
  import { localIsoDate } from "#lib/dates.ts";
  import { countWebOrdersToProcess, webOrdersToProcessLabel } from "#lib/webOrders.ts";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Card from "#lib/ui/Card.svelte";
  import StatusBadge from "#lib/ui/StatusBadge.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import DataTable from "#lib/ui/DataTable.svelte";
  import SortHeader from "#lib/ui/SortHeader.svelte";
  import { sortedBy, type SortState } from "#lib/sort.ts";
  import { statusRank } from "#lib/status.ts";
  import EmptyState from "#lib/ui/EmptyState.svelte";
  import Field from "#lib/ui/Field.svelte";
  import AddressInput from "#lib/ui/AddressInput.svelte";
  import Spinner from "#lib/ui/Spinner.svelte";
  import { IconExternal } from "#lib/ui/icons.ts";
  import type { Tables } from "#lib/database.types.ts";
  import { ONLINE_PAYMENT_METHODS, PAY_ON_DELIVERY_METHODS } from "#lib/paymentMethods.ts";

  /**
   * Boutique en ligne : l'interrupteur qui l'ouvre au public, le lien d'aperçu pour la tester avant,
   * le mode de paiement (en ligne ou à la réception), les réglages de retrait et de livraison et les
   * dernières commandes passées sur le site.
   */
  type Setting = Tables<"shop_setting">;
  type WebOrder = Pick<Tables<"web_order">, "id" | "created_at" | "status" | "expires_at" | "fulfilment" | "total" | "first_name" | "last_name" | "preview" | "sale_id"> & {
    sale: { status: string } | null;
  };

  /* Payée en ligne ou à payer à la réception, une commande devient une vente : son statut est celui de la
     vente (« En attente » si le paiement est à régler : à la réception, stock insuffisant, montant
     différent). À payer à la réception sans vente : la vente a été supprimée. */
  const status = (o: WebOrder) =>
    o.sale
      ? { kind: "sale" as const, value: o.sale.status }
      : {
          kind: "web_order" as const,
          value: o.status === "placed" ? "cancelled" : o.status === "open" && new Date(o.expires_at) <= new Date() ? "expired" : o.status,
        };
  const ORDER_SORT_VALUES = {
    date: (o: WebOrder) => o.created_at,
    customer: (o: WebOrder) => `${o.first_name} ${o.last_name}`,
    status: (o: WebOrder) => statusRank(status(o).kind, status(o).value),
    total: (o: WebOrder) => o.total,
  };

  let { data } = $props();

  let loading = $state(true);
  let error = $state("");
  let success = $state("");
  let setting = $state<Setting | null>(null);
  let orders = $state.raw<WebOrder[]>([]);
  let toProcess = $state(0);
  let orderSort = $state<SortState<keyof typeof ORDER_SORT_VALUES>>({ key: "date", dir: "desc" });
  let sortedOrders = $derived(sortedBy(orders, orderSort, ORDER_SORT_VALUES));
  let form = $state({ pickup_address: "", delivery_fee: "", free_delivery_from: "", delivery_postcodes: "" });
  let saving = $state(false);
  let confirmOpen = $state(false);

  /** Paiement en ligne choisi, mais le serveur ne peut pas le prendre. */
  let onlineBlocked = $derived(!!data.paymentBlocker && !!setting?.online_payment);
  let previewHref = $derived(setting ? `/apercu-boutique?t=${setting.preview_token}` : "");

  onMount(async () => {
    try {
      const [s, o, count] = await Promise.all([
        supabase.from("shop_setting").select("*").maybeSingle(),
        supabase
          .from("web_order")
          .select("id, created_at, status, expires_at, fulfilment, total, first_name, last_name, preview, sale_id, sale ( status )")
          .order("created_at", { ascending: false })
          .limit(50),
        countWebOrdersToProcess(),
      ]);
      if (s.error || !s.data) throw new Error(s.error?.message ?? "Réglages de la boutique introuvables (migration appliquée ?)");
      if (o.error) throw new Error(o.error.message);
      setting = s.data;
      orders = o.data ?? [];
      toProcess = count;
      form = {
        pickup_address: s.data.pickup_address ?? "",
        delivery_fee: String(s.data.delivery_fee ?? 0),
        free_delivery_from: s.data.free_delivery_from == null ? "" : String(s.data.free_delivery_from),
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

  async function savePayment(online: boolean) {
    error = success = "";
    try {
      await update({ online_payment: online });
      success = online ? "Les commandes se paient en ligne (Stripe)." : "Les commandes se paient à la réception.";
    } catch (e) {
      error = errorMessage(e);
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    error = success = "";
    /* toNumber lirait « cinq » comme 0 : livraison offerte par erreur. */
    if (!/^\d+([.,]\d{1,2})?$/.test(form.delivery_fee.trim() || "0")) {
      error = "Frais de livraison : un montant en euros, par exemple 5 ou 7,50 (0 : offerte).";
      return;
    }
    if (form.free_delivery_from.trim() && !/^\d+([.,]\d{1,2})?$/.test(form.free_delivery_from.trim())) {
      error = "Livraison offerte dès : un montant en euros, ou vide pour jamais.";
      return;
    }
    const fee = toNumber(form.delivery_fee);
    const freeFrom = toNumber(form.free_delivery_from);
    saving = true;
    try {
      await update({
        pickup_address: form.pickup_address.trim() || null,
        delivery_fee: fee,
        free_delivery_from: freeFrom > 0 ? freeFrom : null,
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

</script>

<ManagePageShell title="Boutique en ligne" subtitle="Vente sur le site : ouverture, paiement, retrait et livraison, commandes">
  {#if loading}
    <Spinner />
  {:else}
    {#if error}<div class="error-message" role="alert">{error}</div>{/if}
    {#if success}<div class="success-message" role="status">{success}</div>{/if}
    {#if setting}
      <div class="cards">
        <Card title="Vente en ligne" subtitle={onlineBlocked && setting.enabled ? "Ouverte, mais personne ne peut commander : voir « Paiement »." : setting.enabled ? "Ouverte : les visiteurs peuvent commander." : "Fermée : le site propose « Commander » vers le formulaire de contact."}>
          <div class="ui-row-actions">
            <Button variant="secondary" onclick={() => (confirmOpen = true)}>
              {setting.enabled ? "Fermer la vente en ligne" : "Ouvrir la vente en ligne"}
            </Button>
            {#if !setting.enabled}
              <Button href={previewHref} target="_blank"><IconExternal size={16} strokeWidth={1.75} /> Tester la boutique (aperçu)</Button>
            {/if}
          </div>
          {#if !setting.enabled}
            <p class="t-caption hint">
              L’aperçu ouvre la boutique pour votre navigateur seulement (30 jours). Une commande passée en aperçu est réelle : elle crée
              une vente (payée en ligne, ou en attente du paiement à la réception) ; elle est marquée « aperçu ».
            </p>
          {/if}
        </Card>

        <Card title="Paiement">
          {#if onlineBlocked}
            <div class="warning-message" role="alert">
              La boutique reste fermée pour les visiteurs : elle demande un paiement en ligne qui ne peut pas être pris. {data.paymentBlocker}
              En attendant, choisissez « À la réception ».
            </div>
          {/if}
          <div class="ui-row-actions" role="radiogroup" aria-label="Paiement des commandes">
            {#each [{ online: false, label: "À la réception" }, { online: true, label: "En ligne (Stripe)" }] as o (o.online)}
              <label class="ui-chip">
                <input type="radio" name="shop-payment" checked={setting.online_payment === o.online} disabled={o.online && !!data.paymentBlocker} onchange={() => savePayment(o.online)} />
                {o.label}
              </label>
            {/each}
          </div>
          <p class="t-caption hint">
            {#if setting.online_payment}
              Le client paie à la commande ({ONLINE_PAYMENT_METHODS}) ; la vente est créée « Payée ». Demande le compte
              Stripe configuré (clés et webhook).
            {:else}
              Le client commande sans payer et règle à la réception, {PAY_ON_DELIVERY_METHODS}. La commande crée une vente « En attente », qui
              réserve son stock : marquez-la payée à l’encaissement, ou supprimez-la si le client se désiste.
              {#if data.paymentBlocker}Le paiement en ligne ne peut pas être choisi pour l’instant. {data.paymentBlocker}{/if}
            {/if}
          </p>
        </Card>

        <Card title="Retrait et livraison">
          <form class="ui-grid-2" onsubmit={save}>
            <div class="wide">
              <Field id="shop-pickup" label="Adresse de retrait" help="Affichée dans le panier pour le retrait (gratuit). Vide : vous la donnez en convenant du moment.">
                {#snippet children({ describedby })}
                  <AddressInput id="shop-pickup" {describedby} bind:value={form.pickup_address} full />
                {/snippet}
              </Field>
            </div>
            <Field id="shop-fee" label="Frais de livraison (€)" help="0 : livraison offerte.">
              {#snippet children({ describedby })}
                <input id="shop-fee" class="ui-control" inputmode="decimal" aria-describedby={describedby} bind:value={form.delivery_fee} />
              {/snippet}
            </Field>
            <Field id="shop-free-from" label="Livraison offerte dès (€)" help="Montant des bouteilles. Vide : jamais offerte.">
              {#snippet children({ describedby })}
                <input id="shop-free-from" class="ui-control" inputmode="decimal" aria-describedby={describedby} bind:value={form.free_delivery_from} />
              {/snippet}
            </Field>
            <div class="wide">
            <Field id="shop-postcodes" label="Codes postaux livrés" help="Séparés par des virgules. Vide : retrait seulement.">
              {#snippet children({ describedby })}
                <input id="shop-postcodes" class="ui-control" aria-describedby={describedby} bind:value={form.delivery_postcodes} placeholder="7190, 7191, 7090" />
              {/snippet}
            </Field>
            </div>
            <div class="wide ui-row-actions">
              <Button variant="primary" type="submit" disabled={saving}>Enregistrer</Button>
            </div>
          </form>
        </Card>

        <Card title="Commandes en ligne" subtitle="Les 50 dernières ; une commande payée devient une vente.">
          {#if toProcess}
            <p class="to-process">
              <strong>{webOrdersToProcessLabel(toProcess)}</strong> : à encaisser, à vérifier ou à remettre au client. Une commande n’est plus
              comptée une fois encaissée à la réception, ou marquée « Livrée » si elle était payée d’avance (en ligne, virement).
            </p>
          {/if}
          {#if !orders.length}
            <EmptyState title="Aucune commande en ligne" compact />
          {:else}
            <DataTable caption="Commandes en ligne">
              <thead>
                <tr>
                  <SortHeader column="date" label="Date" firstDir="desc" bind:sort={orderSort} />
                  <SortHeader column="customer" label="Client" bind:sort={orderSort} />
                  <th scope="col">Retrait ou livraison</th>
                  <th scope="col">Paiement</th>
                  <SortHeader column="status" label="Statut" bind:sort={orderSort} />
                  <SortHeader column="total" label="Total" num bind:sort={orderSort} />
                </tr>
              </thead>
              <tbody>
                {#each sortedOrders as o (o.id)}
                  {const st = $derived(status(o))}
                  <tr>
                    <td>{formatDate(localIsoDate(o.created_at))}</td>
                    <td>{o.first_name} {o.last_name}{#if o.preview}<span class="t-muted"> · aperçu</span>{/if}</td>
                    <td>{o.fulfilment === "delivery" ? "Livraison" : "Retrait"}</td>
                    <td>{o.status === "placed" ? "À la réception" : "En ligne"}</td>
                    <td>
                      {#if o.sale_id}<a href="/manage/sales?facture={o.sale_id}" aria-label="Voir la vente"><StatusBadge kind={st.kind} status={st.value} /></a>
                      {:else}<StatusBadge kind={st.kind} status={st.value} />{/if}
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
          : "Tous les visiteurs pourront commander sur le site. Vérifiez avant les conditions de vente, les prix et la zone de livraison."}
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

  .to-process {
    margin: 0 0 12px;
  }
</style>
