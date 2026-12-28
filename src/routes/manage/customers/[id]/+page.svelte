<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { fetchAllRows, supabase } from "#lib/supabase.ts";
  import { errorMessage } from "#lib/async.ts";
  import { fetchCustomers, fetchStockMap } from "#lib/manageData.ts";
  import { goto } from "$app/navigation";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import StarRating from "#lib/components/site/StarRating.svelte";
  import { customerDisplayLabel, lastNameLike, namesakes } from "#lib/customerDisplay.ts";
  import type { Customer } from "#lib/types.ts";
  import { REVENUE_STATUSES, lineTotal, type SaleItemRow } from "#lib/analytics.ts";
  import { daysUntil, localIsoDate } from "#lib/dates.ts";
  import { mailtoHref } from "#lib/contact.ts";
  import { fetchLatestFeedback } from "#lib/live.ts";
  import { MAIN_ROBES, isDiscontinued, robePreference, lotLabel, lotLabelSelect, lotShortLabel, wineRobe } from "#lib/products.ts";
  import { styleByKey, type ProductStyleKey } from "#lib/productStyles.ts";
  import { KIND_STYLES } from "#lib/productKinds.ts";
  import { formatDate, formatEUR } from "#lib/format.ts";
  import { SALE_SORT_VALUES } from "#lib/sales.ts";
  import { sortedBy, type SortState } from "#lib/sort.ts";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import Card from "#lib/ui/Card.svelte";
  import RowMenu from "#lib/ui/RowMenu.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import Modal from "#lib/ui/Modal.svelte";
  import Field from "#lib/ui/Field.svelte";
  import Select from "#lib/ui/Select.svelte";
  import CustomerAutocomplete from "#lib/components/manage/CustomerAutocomplete.svelte";
  import DataTable from "#lib/ui/DataTable.svelte";
  import SortHeader from "#lib/ui/SortHeader.svelte";
  import EmptyState from "#lib/ui/EmptyState.svelte";
  import StatusBadge from "#lib/ui/StatusBadge.svelte";
  import StyleDot from "#lib/ui/StyleDot.svelte";
  import { IconDownload, IconGlasses, IconMailX, IconMerge, IconPencil, IconPlus, IconReceipt, IconSend, IconSparkle, IconTrash } from "#lib/ui/icons.ts";
  import Spinner from "#lib/ui/Spinner.svelte";

  const customerId = page.params.id ?? "";

  let loading = $state(true);
  let error = $state("");
  /** Échec d'une action : la fiche reste affichée. */
  let actionError = $state("");
  let customer = $state<any>(null);
  let sales = $state<any[]>([]);
  /* Par défaut, la plus récente d'abord (ordre du chargement). */
  let saleSort = $state<SortState<keyof typeof SALE_SORT_VALUES>>({ key: "date", dir: "desc" });
  let sortedSales = $derived(sortedBy(sales, saleSort, SALE_SORT_VALUES));
  let tastings = $state<any[]>([]);
  let feedback = $state<any[]>([]);
  let lots = $state.raw<any[]>([]);
  /** Clients du même nom de famille (le bandeau « Doublon possible » filtre ensuite les homonymes). */
  let sameLastName = $state.raw<Customer[]>([]);
  /** Lectures secondaires en échec (lots, stock, dégustations) : fiche affichée, incomplète. */
  let warnings = $state<string[]>([]);
  /** null : stock illisible, les suggestions (lots en stock) ne peuvent pas être calculées. */
  let stock = $state<Map<string, number> | null>(new Map());

  /** Désinscription des campagnes : sa date, null s'il les reçoit, undefined sans email ou illisible. */
  let unsubscribedAt = $state<string | null | undefined>(undefined);

  onMount(load);

  async function load() {
    loading = true;
    error = "";
    warnings = [];
    try {
      const [cRes, sRes, tRes, vRes, iRes] = await Promise.all([
        supabase.from("customer").select("*, country ( name, flag )").eq("id", customerId).maybeSingle(),
        supabase
          .from("sale")
          .select("id, date, status, total_price, invoice_number, note, sale_item ( * )")
          .eq("customer_id", customerId)
          .order("date", { ascending: false }),
        supabase
          .from("tasting_customer")
          .select("tasting ( id, name, date, location )")
          .eq("customer_id", customerId),
        fetchAllRows<any>((from, to) =>
          supabase
            .from("lot")
            .select(`id, product_id, price, purchase_price, discontinued_at, ${lotLabelSelect("id, product_type ( name, category, kind )")}`)
            .order("id")
            .range(from, to),
        ).catch((e) => {
          warnings = [...warnings, `Produits indisponibles, achats et suggestions incomplets : ${errorMessage(e)}`];
          return [];
        }),
        /* Le stock ne sert qu'aux suggestions : sans lui, le reste de la fiche reste lisible. */
        fetchStockMap().catch((e) => {
          warnings = [...warnings, `Stock indisponible : ${errorMessage(e)}`];
          return null;
        }),
      ]);
      const failed = [cRes, sRes].find((r) => r.error);
      if (failed?.error) throw new Error(failed.error.message);
      if (tRes.error) warnings = [...warnings, `Dégustations indisponibles : ${tRes.error.message}`];
      customer = cRes.data;
      sales = sRes.data || [];
      tastings = ((tRes.data || []) as any[])
        .map((r) => r.tasting)
        .filter(Boolean)
        .sort((a, b) => b.date.localeCompare(a.date));
      lots = vRes;
      stock = iRes;

      if (customer) {
        const [namesakeRes, latestFeedback, unsubscribed] = await Promise.all([
          /* Simple signalement : en échec, la fiche s'affiche sans bandeau. */
          supabase.from("customer").select("*").ilike("last_name", lastNameLike(customer)).neq("id", customerId),
          customer.email
            ? fetchLatestFeedback({ guestEmail: customer.email }).catch((e) => {
                warnings = [...warnings, `Notes en dégustation indisponibles : ${errorMessage(e)}`];
                return [];
              })
            : [],
          fetchUnsubscribedAt().catch((e) => {
            warnings = [...warnings, `Inscription aux campagnes illisible : ${errorMessage(e)}`];
            return undefined;
          }),
        ]);
        sameLastName = namesakeRes.data || [];
        feedback = latestFeedback.filter((f) => f.rating || f.comment);
        unsubscribedAt = unsubscribed;
      }
    } catch (e) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
  }

  let lotById = $derived(new Map(lots.map((v) => [v.id, v])));
  let paidSales = $derived(sales.filter((s) => REVENUE_STATUSES.includes(s.status)));
  let revenue = $derived(paidSales.reduce((s, x) => s + Number(x.total_price || 0), 0));
  let avgBasket = $derived(paidSales.length ? revenue / paidSales.length : 0);
  let lastSale = $derived(sales.find((s) => s.status !== "cancelled") ?? null);

  /* Produits achetés (agrégés par lot, ventes non annulées). */
  let bought = $derived((() => {
    const map = new Map<string, { lot: any; qty: number; spent: number; last: string }>();
    for (const s of sales) {
      if (s.status === "cancelled") continue;
      for (const it of (s.sale_item || []) as SaleItemRow[]) {
        if (!it.lot_id) continue;
        const v = lotById.get(it.lot_id);
        if (!v) continue;
        const cur = map.get(v.id) ?? { lot: v, qty: 0, spent: 0, last: s.date };
        cur.qty += Number(it.quantity) || 0;
        cur.spent += lineTotal(it);
        if (s.date > cur.last) cur.last = s.date;
        map.set(v.id, cur);
      }
    }
    return [...map.values()].sort((a, b) => b.qty - a.qty);
  })());

  let totalBottles = $derived(bought.reduce((s, b) => s + b.qty, 0));

  /* Préférences : répartition par robe (toujours rouge / blanc / rosé, les autres produits achetés) et producteur préféré. */
  /* Blanc, rouge, rosé : ordre de cette fiche à égalité (les filtres des produits mettent le rouge d'abord). */
  const ROBE_ORDER: ProductStyleKey[] = ["white", "red", "rose"];
  let { qty: robeQty, order: allRobes, favorite: favRobe } = $derived(
    robePreference(bought.map((b) => ({ type: b.lot.product?.product_type, qty: b.qty })), [...ROBE_ORDER, ...KIND_STYLES]),
  );
  let robeOrder = $derived(allRobes.filter((r) => MAIN_ROBES.includes(r) || robeQty[r]));

  let favoriteProducer = $derived((() => {
    const map = new Map<string, number>();
    for (const b of bought) {
      const n = b.lot.product?.producer?.name || "—";
      map.set(n, (map.get(n) ?? 0) + b.qty);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;
  })());

  /* Suggestions de relance : lots en stock, jamais un lot « plus jamais disponible ». */
  let suggestions = $derived((() => {
    const boughtIds = new Set(bought.map((b) => b.lot.id));
    const out: { lot: any; reason: string }[] = [];
    const seen = new Set<string>();
    const push = (v: any, reason: string) => {
      if (!v || isDiscontinued(v) || seen.has(v.id) || boughtIds.has(v.id) || (stock?.get(v.id) ?? 0) <= 0) return;
      seen.add(v.id);
      out.push({ lot: v, reason });
    };

    for (const b of bought) {
      const year = b.lot.year ?? b.lot.production_year;
      for (const v of lots) {
        if (v.product_id === b.lot.product_id && (v.year ?? v.production_year) > year) {
          push(v, `Plus récent qu’un produit acheté (${b.qty} bt.)`);
        }
      }
    }
    for (const f of feedback) {
      if ((f.rating ?? 0) >= 4) push(lotById.get(f.lot_id), `Noté ${f.rating}★ en dégustation`);
    }
    if (favRobe) {
      for (const v of lots) {
        if (out.length >= 6) break;
        if (wineRobe(v.product?.product_type).key === favRobe) push(v, `Dans ses goûts (${styleByKey(favRobe).label.toLowerCase()})`);
      }
    }
    return out.slice(0, 6);
  })());

  /* Cases « À lui proposer » : toutes cochées par défaut. */
  let unchecked = $state(new Set<string>());
  let selectedSuggestions = $derived(suggestions.filter((sg) => !unchecked.has(sg.lot.id)));
  function toggleSuggestion(id: string) {
    const next = new Set(unchecked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    unchecked = next;
  }

  function mailto(): string {
    if (!customer?.email) return "";
    const lines = selectedSuggestions.map((s) => `- ${lotLabel(s.lot)}${s.lot.price ? ` (${formatEUR(s.lot.price)})` : ""}`);
    const body = `Bonjour ${customer.first_name},\n\nJ’ai pensé à vous :\n${lines.join("\n")}\n\nÀ bientôt,\nMezzaterra`;
    return mailtoHref(customer.email, { subject: "Quelques idées pour vous", body });
  }

  let lastSaleDays = $derived(lastSale ? -daysUntil(lastSale.date) : null);

  /* Suppression (même opération que dans la liste des clients). */
  let confirmOpen = $state(false);
  let deleting = $state(false);
  async function deleteCustomer() {
    deleting = true;
    const { error: delErr } = await supabase.from("customer").delete().eq("id", customerId);
    deleting = false;
    if (delErr) {
      error = delErr.message;
      confirmOpen = false;
      return;
    }
    await goto("/manage/customers");
  }

  /* Campagnes : l'adresse telle que la base et l'envoi la comparent (minuscules, sans espaces). */
  let campaignEmail = $derived<string>((customer?.email ?? "").trim().toLowerCase());
  let unsubscribeOpen = $state(false);

  async function fetchUnsubscribedAt(): Promise<string | null | undefined> {
    if (!campaignEmail) return undefined;
    const { data, error: readErr } = await supabase
      .from("email_recipient")
      .select("unsubscribed_at")
      .eq("email", campaignEmail)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    return data?.unsubscribed_at ?? null;
  }

  /** Même désinscription que le lien des campagnes : le jeton de son adresse, puis unsubscribe_token. */
  async function unsubscribe() {
    actionError = "";
    try {
      const { data, error: tokenErr } = await supabase.rpc("campaign_recipients", { p_emails: [campaignEmail] });
      if (tokenErr) throw new Error(tokenErr.message);
      /* Pas de jeton : l'adresse est déjà désinscrite. */
      if (data.length) {
        const { data: done, error: e } = await supabase.rpc("unsubscribe_token", { p_token: data[0].token });
        if (e || !done) throw new Error(e?.message || "adresse introuvable");
      }
      unsubscribedAt = await fetchUnsubscribedAt();
    } catch (e) {
      actionError = `Désinscription à vérifier : ${errorMessage(e)}`;
    }
  }

  /* Fusion avec une autre fiche (doublon) : la plus ancienne est gardée, l'autre supprimée. */
  let sameName = $derived(customer ? namesakes(customer, sameLastName) : []);
  let mergeOpen = $state(false);
  /** Tous les clients, chargés à la première ouverture de la fusion (null pendant le chargement). */
  let customers = $state.raw<Customer[] | null>(null);
  let mergeWithId = $state("");
  let merging = $state(false);
  let mergeError = $state("");
  let mergeWith = $derived(
    [...(customers ?? []), ...sameLastName].find((c) => c.id === mergeWithId) ?? null,
  );
  let mergePair = $derived(
    mergeWith ? (mergeWith.created_at < customer.created_at ? { keep: mergeWith, drop: customer } : { keep: customer, drop: mergeWith }) : null,
  );
  /** Deux emails différents : l'admin choisit celui qui reste (par défaut, celui de la fiche la plus récente). */
  let emailConflict = $derived(
    !!mergePair?.keep.email && !!mergePair.drop.email && mergePair.keep.email.toLowerCase() !== mergePair.drop.email.toLowerCase(),
  );
  let emailFrom = $state<"keep" | "drop">("drop");

  async function openMerge(withId = sameName.length === 1 ? sameName[0].id : "") {
    mergeWithId = withId;
    emailFrom = "drop";
    mergeError = "";
    mergeOpen = true;
    if (customers?.length) return;
    try {
      customers = (await fetchCustomers()).filter((c) => c.id !== customerId);
    } catch (e) {
      customers = [];
      mergeError = `Clients indisponibles : ${errorMessage(e)}`;
    }
  }

  async function merge() {
    if (!mergePair) return;
    const { keep, drop } = mergePair;
    merging = true;
    mergeError = "";
    const { error: mergeErr } = await supabase.rpc("merge_customers", {
      p_from: drop.id,
      p_into: keep.id,
      p_keep_from_email: emailConflict && emailFrom === "drop",
    });
    merging = false;
    if (mergeErr) {
      mergeError = mergeErr.message;
      return;
    }
    mergeOpen = false;
    customers = null;
    if (keep.id === customerId) await load();
    else await goto(`/manage/customers/${keep.id}`);
  }

  function customerSummary(c: Customer): string {
    return [`Client depuis le ${formatDate(localIsoDate(c.created_at))}`, c.email, c.phone_number].filter(Boolean).join(" · ");
  }

  let menuItems = $derived([
    { label: "Modifier", icon: IconPencil, href: `/manage/customers?edit=${customerId}` },
    { label: "Fusionner avec un autre client…", icon: IconMerge, onSelect: () => openMerge() },
    ...(campaignEmail && !unsubscribedAt
      ? [{ label: "Désinscrire des campagnes…", icon: IconMailX, onSelect: () => (unsubscribeOpen = true) }]
      : []),
    { label: "Supprimer…", icon: IconTrash, danger: true, separator: true, onSelect: () => (confirmOpen = true) },
  ]);
</script>

<svelte:head>
  <title>{customer ? customerDisplayLabel(customer) : "Client"} - Gestion</title>
</svelte:head>

<ManagePageShell
  title={customer ? `${customer.first_name} ${customer.last_name}`.trim() : "Client"}
  subtitle={customer ? [`Client depuis le ${formatDate(localIsoDate(customer.created_at))}`, customer.company_name, customer.city].filter(Boolean).join(" · ") : ""}
  back={{ href: "/manage/customers", label: "Clients" }}
>
  {#snippet actions()}
      {#if customer}
        <Button href="/manage/sales?nouvelle=1&client={customerId}">Nouvelle vente</Button>
        {#if customer.email && selectedSuggestions.length}
          <Button variant="primary" href={mailto()}><IconSend size={16} strokeWidth={1.75} /> Envoyer des suggestions</Button>
        {/if}
        <RowMenu items={menuItems} label="Plus d’actions pour ce client" />
      {/if}
  {/snippet}

  {#if loading}
    <Spinner />
  {:else if error}
    <div class="error-message" role="alert">{error}</div>
  {:else if !customer}
    <EmptyState title="Client introuvable" text="Il a peut-être été supprimé." />
  {:else}
    {#if actionError}<div class="error-message" role="alert">{actionError}</div>{/if}
    {#each warnings as w}<div class="error-message" role="alert">{w}</div>{/each}
    {#each sameName as other (other.id)}
      <div class="namesake">
        <Card>
          <div class="namesake-row">
            <span>
              <strong>Doublon possible :</strong> <a href="/manage/customers/{other.id}">{customerDisplayLabel(other)}</a> porte le même nom.
              <span class="t-caption">{customerSummary(other)}</span>
            </span>
            <Button size="sm" onclick={() => openMerge(other.id)}><IconMerge size={14} strokeWidth={1.75} /> Fusionner…</Button>
          </div>
        </Card>
      </div>
    {/each}
    <div class="top">
      <Card title="Coordonnées" id="coords">
        <dl class="coords">
          {#if customer.email}<dt>Email</dt><dd><a href={mailtoHref(customer.email)}>{customer.email}</a></dd>{/if}
          {#if unsubscribedAt !== undefined}
            <dt>Campagnes</dt>
            <dd>{unsubscribedAt ? `Désinscrit le ${formatDate(localIsoDate(unsubscribedAt))}` : "Peut en recevoir"}</dd>
          {/if}
          {#if customer.phone_number}<dt>Téléphone</dt><dd><a href="tel:{customer.phone_number.replace(/\s/g, '')}">{customer.phone_number}</a></dd>{/if}
          {#if customer.company_name}<dt>Société</dt><dd>{customer.company_name}{customer.vat ? ` · TVA ${customer.vat}` : ""}</dd>{/if}
          {#if customer.city || customer.address_line_1}
            <dt>Adresse</dt>
            <dd>
              {[customer.address_line_1, customer.address_line_2].filter(Boolean).join(", ")}<br />
              {[customer.zip_code, customer.city].filter(Boolean).join(" ")}{customer.country?.name ? ` · ${customer.country.name}` : ""}
            </dd>
          {/if}
          <dt>Client depuis</dt><dd>{formatDate(localIsoDate(customer.created_at))}</dd>
        </dl>
      </Card>

      <section class="stats" aria-label="Chiffres clés">
        <div class="stat"><span class="t-caption">CA encaissé</span><span class="stat-v">{formatEUR(revenue)}</span></div>
        <div class="stat"><span class="t-caption">Achats</span><span class="stat-v">{paidSales.length}</span></div>
        <div class="stat"><span class="t-caption">Panier moyen</span><span class="stat-v">{paidSales.length ? formatEUR(avgBasket) : "—"}</span></div>
        <div class="stat"><span class="t-caption">Bouteilles</span><span class="stat-v">{totalBottles}</span></div>
        <div class="stat"><span class="t-caption">Dégustations</span><span class="stat-v">{tastings.length}</span></div>
        <div class="stat">
          <span class="t-caption">Dernier achat</span>
          <span class="stat-v">{lastSale ? formatDate(lastSale.date) : "—"}</span>
          {#if lastSaleDays != null}<span class="t-caption t-warn">il y a {lastSaleDays} jour{lastSaleDays > 1 ? "s" : ""}</span>{/if}
        </div>
      </section>
    </div>

    <div class="grid">
      <Card title="Ses goûts" id="tastes">
        {#if totalBottles === 0}
          <EmptyState icon={IconReceipt} title="Pas encore d’achat" compact />
        {:else}
          <div class="share-bar" role="img" aria-label="Répartition des achats par robe">
            {#each robeOrder as r}
              {#if robeQty[r]}<span class="seg" style="flex: {robeQty[r]}; background: {styleByKey(r).color}"></span>{/if}
            {/each}
          </div>
          <ul class="legend">
            {#each robeOrder as r}
              <li class={{ muted: !robeQty[r] }}>
                <StyleDot robe={r} />
                <strong>{styleByKey(r).label}</strong>
                {Math.round((robeQty[r] / totalBottles) * 100)} %
              </li>
            {/each}
          </ul>
          {#if favoriteProducer}
            <div class="fav">
              <span class="t-caption">Domaine préféré</span>
              <p><strong>{favoriteProducer[0]}</strong> · {favoriteProducer[1]} bt.</p>
            </div>
          {/if}
        {/if}
      </Card>

      <Card title="À lui proposer" id="suggest">
        {#snippet actions()}
                        <span class="t-caption">{selectedSuggestions.length} produit{selectedSuggestions.length > 1 ? "s" : ""} sélectionné{selectedSuggestions.length > 1 ? "s" : ""} pour l’envoi</span>
                      {/snippet}
        {#if suggestions.length === 0}
          <EmptyState
            icon={IconSparkle}
            title={!stock ? "Stock indisponible : suggestions impossibles" : "Pas de suggestion pour l’instant"}
            compact
          />
        {:else}
          <ul class="list">
            {#each suggestions as sg (sg.lot.id)}
              <li>
                <label class="suggest">
                  <input type="checkbox" checked={!unchecked.has(sg.lot.id)} onchange={() => toggleSuggestion(sg.lot.id)} />
                  <StyleDot type={sg.lot.product?.product_type} />
                  <span class="list-main">
                    <span><strong>{lotShortLabel(sg.lot)}</strong><span class="t-muted">&nbsp;· {sg.lot.product?.producer?.name ?? ""}</span></span>
                    <span class={["t-caption", { "t-warn": (stock?.get(sg.lot.id) ?? 0) <= 3 }]}>
                      {sg.reason}{(stock?.get(sg.lot.id) ?? 0) <= 3 ? ` · plus que ${stock?.get(sg.lot.id)} bt.` : ""}
                    </span>
                  </span>
                  <span class="price">{formatEUR(sg.lot.price)}</span>
                </label>
              </li>
            {/each}
          </ul>
          {#if !customer.email}<p class="t-caption">Pas d’email enregistré : ajoutez-en un pour envoyer ces suggestions.</p>{/if}
        {/if}
      </Card>

      <Card title="Produits achetés" id="bought">
        {#if bought.length === 0}
          <EmptyState icon={IconReceipt} title="Aucun achat" compact />
        {:else}
          <ul class="list">
            {#each bought as b}
              <li>
                <StyleDot type={b.lot.product?.product_type} />
                <span class="list-main">
                  <span><strong>{lotShortLabel(b.lot)}</strong><span class="t-muted">&nbsp;· {b.lot.product?.producer?.name ?? ""}</span></span>
                  <span class="t-caption">Dernier achat le {formatDate(b.last)}</span>
                </span>
                <strong>{b.qty} bt.</strong>
              </li>
            {/each}
          </ul>
        {/if}
      </Card>

      <Card title="Dégustations" id="tastings">
        {#if tastings.length === 0}
          <EmptyState icon={IconGlasses} title="Aucune dégustation associée" compact />
        {:else}
          <ul class="list">
            {#each tastings as t}
              <li>
                <span class="tile" aria-hidden="true"><IconGlasses size={16} strokeWidth={1.75} /></span>
                <span class="list-main">
                  <strong>{t.name || "Dégustation"}</strong>
                  <span class="t-caption">{formatDate(t.date)}{t.location ? ` · ${t.location}` : ""}</span>
                </span>
                <a href="/manage/tastings/{t.id}/live">Ouvrir</a>
              </li>
            {/each}
          </ul>
        {/if}
        {#if feedback.length}
          <h3 class="t-label sub-title">Ses notes en direct</h3>
          <ul class="list">
            {#each feedback as f}
              <li>
                <span class="list-main">
                  <strong>{lotShortLabel(lotById.get(f.lot_id))}</strong>
                  {#if f.comment}<span class="t-caption">« {f.comment} »</span>{/if}
                </span>
                {#if f.rating}<StarRating value={f.rating} readonly size="0.9rem" />{/if}
              </li>
            {/each}
          </ul>
        {/if}
      </Card>
    </div>

    <Card title="Historique des ventes" id="history" padded={false}>
      {#if sales.length === 0}
        <EmptyState icon={IconReceipt} title="Aucune vente" compact>
          <Button size="sm" href="/manage/sales?nouvelle=1&client={customerId}"><IconPlus size={14} strokeWidth={1.75} /> Nouvelle vente</Button>
        </EmptyState>
      {:else}
        <div class="history">
          <DataTable caption="Historique des ventes">
            <thead>
              <tr>
                <SortHeader column="date" label="Date" firstDir="desc" bind:sort={saleSort} />
                <th scope="col">Facture</th>
                <SortHeader column="status" label="Statut" bind:sort={saleSort} />
                <th scope="col">Articles</th>
                <SortHeader column="total" label="Total" num bind:sort={saleSort} />
                <th scope="col" class="col-actions"><span class="sr-only">Facture</span></th>
              </tr>
            </thead>
            <tbody>
              {#each sortedSales as s (s.id)}
                <tr>
                  <td>{formatDate(s.date)}</td>
                  <td>
                    {#if s.invoice_number}<a href="/manage/sales?facture={s.id}">{s.invoice_number}</a>{:else}<span class="t-muted">—</span>{/if}
                  </td>
                  <td><StatusBadge status={s.status} /></td>
                  <td class="items">
                    {#each s.sale_item || [] as it, i}
                      {#if i > 0}<span class="t-muted">&nbsp;· </span>{/if}
                      {#if it.lot_id}
                        {const v = $derived(lotById.get(it.lot_id))}
                        <span class="item"><StyleDot type={v?.product?.product_type} /> {it.quantity} × {lotShortLabel(v)}<span class="t-muted">&nbsp;· {v?.product?.producer?.name ?? ""}</span></span>
                      {:else}
                        <span class="item">{it.quantity} × {it.note || "Dégustation"}</span>
                      {/if}
                    {/each}
                  </td>
                  <td class="num">
                    {#if s.status === "cancelled"}<s class="t-muted">{formatEUR(s.total_price)}</s>{:else}<strong>{formatEUR(s.total_price)}</strong>{/if}
                  </td>
                  <td class="col-actions">
                    {#if s.status === "closed"}
                      <IconButton label="Télécharger la facture {s.invoice_number ?? ''}" href="/manage/sales?telecharger={s.id}">
                        <IconDownload size={18} strokeWidth={1.75} />
                      </IconButton>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </DataTable>
        </div>
      {/if}
    </Card>
  {/if}
</ManagePageShell>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Supprimer ce client ?"
  busy={deleting}
  message={customer
    ? `${customer.first_name} ${customer.last_name} sera supprimé de vos clients. ${sales.length ? `Il a ${sales.length} vente(s) : la suppression sera refusée par la base si elles y sont liées.` : "Aucune vente n’est liée à ce client."}`
    : ""}
  onconfirm={deleteCustomer}
/>

<ConfirmDialog
  bind:open={unsubscribeOpen}
  title="Désinscrire ce client des campagnes ?"
  confirmLabel="Oui, désinscrire"
  message={`${campaignEmail} ne recevra plus aucune campagne, sauf s’il se réinscrit sur l’accueil du site. Sa fiche et ses ventes ne changent pas.`}
  action={unsubscribe}
/>

<Modal open={mergeOpen} title="Fusionner avec un autre client" maxWidth={520} onclose={() => !merging && (mergeOpen = false)}>
  {#if !customers}
    <Spinner />
  {:else}
    <Field id="merge-with" label="Autre fiche du même client">
      {#snippet children({ describedby, invalid })}
        <CustomerAutocomplete id="merge-with" bind:value={mergeWithId} onchange={() => (emailFrom = "drop")} customers={customers ?? []} {describedby} {invalid} />
      {/snippet}
    </Field>
  {/if}
  {#if mergePair}
    <dl class="coords merge-pair">
      <dt>Gardée (la plus ancienne)</dt>
      <dd><strong>{customerDisplayLabel(mergePair.keep)}</strong><span class="t-caption">{customerSummary(mergePair.keep)}</span></dd>
      <dt>Supprimée</dt>
      <dd><strong>{customerDisplayLabel(mergePair.drop)}</strong><span class="t-caption">{customerSummary(mergePair.drop)}</span></dd>
    </dl>
    <p class="t-muted">
      Ventes, réservations (avec leurs places) et dégustations passent sur la fiche gardée. Email, téléphone, société et
      adresse complètent ceux qui lui manquent. La fusion est définitive.
    </p>
    {#if emailConflict}
      <Field id="merge-email" label="Email gardé" help="Celui avec lequel il réserve : sinon sa prochaine réservation recrée une fiche.">
        {#snippet children({ describedby })}
          <Select id="merge-email" bind:value={emailFrom} {describedby}>
            <option value="drop">{mergePair.drop.email}</option>
            <option value="keep">{mergePair.keep.email}</option>
          </Select>
        {/snippet}
      </Field>
    {/if}
  {/if}
  {#if mergeError}<div class="error-message" role="alert">{mergeError}</div>{/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (mergeOpen = false)} disabled={merging}>Annuler</Button>
    <Button variant="primary" onclick={merge} disabled={!mergePair || merging}>{merging ? "Fusion…" : "Fusionner"}</Button>
  {/snippet}
</Modal>

<style>
  .namesake {
    margin-bottom: 16px;
  }

  .namesake-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  .namesake .t-caption {
    display: block;
  }

  .merge-pair {
    margin: 16px 0;
  }

  .merge-pair dd {
    display: flex;
    flex-direction: column;
  }

  .top {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 16px;
    margin-bottom: 16px;
  }

  .coords {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 10px 24px;
    margin: 0;
  }

  .coords dt {
    color: var(--ink-2);
  }

  .coords dd {
    margin: 0;
  }

  .stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    overflow: hidden;
  }

  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 16px 18px;
    border-right: 1px solid var(--border-soft);
    border-bottom: 1px solid var(--border-soft);
  }

  .stat:nth-child(3n) {
    border-right: none;
  }

  .stat:nth-child(n + 4) {
    border-bottom: none;
  }

  .stat-v {
    font-family: var(--font-serif);
    font-weight: 600;
    font-size: 24px;
    line-height: 30px;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    margin-bottom: 16px;
  }

  .share-bar {
    display: flex;
    gap: 2px;
    height: 10px;
    border-radius: 999px;
    overflow: hidden;
    background: var(--border-soft);
  }

  .legend {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
  }

  .legend li {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .legend li.muted {
    color: var(--ink-2);
  }

  .legend li.muted strong {
    font-weight: 500;
  }

  .fav {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--border-soft);
  }

  .fav p {
    margin: 2px 0 0;
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .list li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border-soft);
  }

  .list li:last-child {
    border-bottom: none;
  }

  .list-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 18px;
  }

  .suggest {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    cursor: pointer;
  }

  .suggest input {
    width: 18px;
    height: 18px;
    accent-color: var(--teal-600);
    flex-shrink: 0;
  }

  .price {
    white-space: nowrap;
  }

  .tile {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r-sm);
    background: var(--mist);
    color: var(--teal-600);
  }

  .sub-title {
    margin: 16px 0 4px;
  }

  .history {
    margin-top: -4px;
  }

  .history :global(.ui-table-wrap) {
    border: none;
    border-top: 1px solid var(--border-soft);
    border-radius: 0 0 var(--r-md) var(--r-md);
  }

  .items {
    font-size: 13px;
  }

  .item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  @media (max-width: 1000px) {
    .top,
    .grid {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 767px) {
    .stats {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .stat:nth-child(3n) {
      border-right: 1px solid var(--border-soft);
    }

    .stat:nth-child(2n) {
      border-right: none;
    }

    .stat:nth-child(n + 4) {
      border-bottom: 1px solid var(--border-soft);
    }

    .stat:nth-child(n + 5) {
      border-bottom: none;
    }
  }
</style>
