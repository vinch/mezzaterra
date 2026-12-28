<script lang="ts">
  import { preventDefault } from "#lib/ui/events.ts";

  import { NEW_ROW, supabase } from "#lib/supabase.ts";
  import { getContext, onMount, untrack } from "svelte";
  import type { PageData } from "./$types";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import Modal from "#lib/ui/Modal.svelte";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import StatusBadge from "#lib/ui/StatusBadge.svelte";
  import { isEditable, statusMenuItems, STATUS_META, type SaleStatus } from "#lib/status.ts";
  import type { MenuItem } from "#lib/ui/Menu.svelte";
  import StatusMenuBadge from "#lib/ui/StatusMenuBadge.svelte";
  import RowMenu from "#lib/ui/RowMenu.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import DataTable from "#lib/ui/DataTable.svelte";
  import SortHeader from "#lib/ui/SortHeader.svelte";
  import { sortedBy, type SortState } from "#lib/sort.ts";
  import EmptyState from "#lib/ui/EmptyState.svelte";
  import Field from "#lib/ui/Field.svelte";
  import Select from "#lib/ui/Select.svelte";
  import AmountTypeInput from "#lib/ui/AmountTypeInput.svelte";
  import Stepper from "#lib/ui/Stepper.svelte";
  import StyleDot from "#lib/ui/StyleDot.svelte";
  import {
    IconClock,
    IconDownload,
    IconEuro,
    IconEye,
    IconGlasses,
    IconPencil,
    IconPlus,
    IconReceipt,
    IconSearch,
    IconTrash,
    IconX,
  } from "#lib/ui/icons.ts";
  import { fold, formatDate, formatEUR, formatPercent, initials, toNumber, toNumberOrNull } from "#lib/format.ts";
  import { isoDateOnly, todayIso } from "#lib/dates.ts";
  import { lineTotal } from "#lib/analytics.ts";
  import { robePreference, lotProductLabel, lotShortLabel } from "#lib/products.ts";
  import { styleByKey } from "#lib/productStyles.ts";
  import { bottlesLabel } from "#lib/stock.ts";
  import { revealError } from "#lib/ui/revealError.ts";
  import { REPEAT_MINUTES } from "#lib/mcp.ts";
  import {
    LINE_INCOMPLETE,
    LINE_NOT_ADDED,
    PAYMENT_METHOD_OPTIONS,
    SALE_LINE_ITEMS_SELECT,
    SALE_SORT_VALUES,
    TASTING_LINE_NOTE,
    canChangePaymentMethod,
    globalDiscountAmount,
    isPayableOnline,
    itemsSubtotal,
    lineDiscountError,
    lineDiscountLabel,
    paymentMethodLabel,
    quantitiesByLot,
    saleItemDescription,
    saleTotal,
    saleYearWarning,
    salesLabel,
    stockShortages,
  } from "#lib/sales.ts";
  import { fetchCustomers, fetchLineItems, fetchPickerLots, fetchReservedMap, fetchStockMap } from "#lib/manageData.ts";
  import { reservedLabel } from "#lib/stock.ts";
  import { errorMessage, latestOnly } from "#lib/async.ts";
  import { refreshAll } from "$app/navigation";
  import LotAutocomplete from "#lib/components/manage/LotAutocomplete.svelte";
  import CustomerAutocomplete from "#lib/components/manage/CustomerAutocomplete.svelte";
  import PaymentLinkModal from "#lib/components/manage/PaymentLinkModal.svelte";
  import Spinner from "#lib/ui/Spinner.svelte";
  import Tabs from "#lib/ui/Tabs.svelte";

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  const { refreshCounts } = getContext<{ refreshCounts: () => void }>("manage");

  /** Valeur interne du select « produit » pour une ligne dégustation (sans lot). */
  const TASTING_SELECT_VALUE = "__tasting__";

  /* Rechargé par refreshAll() après une création, une modification ou une suppression. */
  let sales: any[] = $derived(data.sales);
  let customers = $state.raw<any[]>([]);
  let lots = $state.raw<any[]>([]);
  let loading = $state(true);
  let error = $state("");
  /** Modale unique création / édition (`editingSale` les distingue). */
  let formOpen = $state(false);
  let saving = $state(false);
  let showDetailsModal = $state(false);
  let editingSale = $state<any>(null);
  let detailsSale = $state<any>(null);
  let detailsSaleItems = $state<any[]>([]);
  /** Mode de paiement en cours d'enregistrement depuis le détail : la liste est bloquée. */
  let savingPayment = $state(false);
  let detailsPayments = $state<{ amount: number; date: string; outcome: string | null }[]>([]);
  /** Paiement en ligne à régler à la main (résultat de record_stripe_payment). */
  const PAYMENT_OUTCOME_NOTES: Record<string, string> = {
    amount_mismatch: "montant différent du total, à régler",
    already_settled: "vente déjà réglée, à rembourser",
    stock_short: "stock insuffisant à la commande, à régler",
  };
  /** Vente dont la modale « Lien de paiement » est ouverte. */
  let paymentLinkSale = $state<any>(null);

  // Form fields
  let formData = $state({
    date: todayIso(),
    customer_id: "",
    note: "",
    global_discount: "",
    global_discount_type: "amount" as "amount" | "percent",
    payment_method: "",
    tasting_id: "",
  });

  // Sale items
  let saleItems = $state<any[]>([]);
  let selectedLotId = $state("");
  let selectedQuantity = $state("");
  let selectedPrice = $state("");
  let selectedDiscount = $state("");
  /** Par défaut « montant » : sinon une remise saisie sans type était ignorée (discount_type null). */
  let selectedDiscountType = $state<"amount" | "percent">("amount");

  onMount(async () => {
    /* Liens profonds depuis le tableau de bord : ?statut=pending, ?nouvelle=1 */
    const params = new URLSearchParams(window.location.search);
    const st = params.get("statut");
    if (st && Object.hasOwn(STATUS_META, st)) tab = st as Tab;
    const t = params.get("degustation");
    if (t) tastingFilter = t;
    try {
      await Promise.all([
        fetchCustomers().then((c) => (customers = c)),
        loadTastings(),
        formLoad.run(() => fetchLotsWithStock()).then((v) => v && (lots = v)),
      ]);
    } catch (e) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
    if (params.has("nouvelle")) {
      /* Stock tout juste lu : relu seulement si le chargement a échoué. */
      if (lots.length && !hasUnknownStock(lots)) showCreateForm();
      /* Chargement en échec : son message reste affiché plutôt qu'un formulaire incomplet. */
      else if (!error) await openCreateModal();
      const client = params.get("client");
      if (client) formData.customer_id = client;
    }
    const facture = params.get("facture");
    if (facture) {
      const sale = sales.find((x) => x.id === facture);
      if (sale) void openDetailsModal(sale);
    }
    const telecharger = params.get("telecharger");
    if (telecharger) void downloadInvoice(telecharger);
  });

  function getProductDisplayNameWithStock(lot: any, availableStock: number | null) {
    return `${lotProductLabel(lot)} - Stock : ${availableStock ?? "indisponible"}${reservedNote(lot)}`;
  }

  /** « (4 réservées) » : pourquoi le stock proposé est plus bas que celui de la page Stock. */
  const reservedNote = (lot: any) => (lot?.reserved ? ` (${reservedLabel(lot.reserved)})` : "");

  /** Bouteilles encore ajoutables ; null si le stock est illisible (rien d'ajoutable). */
  function getAvailableStock(lotId: string): number | null {
    if (lotId === TASTING_SELECT_VALUE) {
      return 999999;
    }
    const lot = lotById.get(lotId);
    if (!lot) return 0;
    if (lot.stock == null) return null;

    const stock = lot.stock;
    // Subtract quantities already in saleItems
    const alreadyAdded = saleItems
      .filter((item) => item.lot_id === lotId)
      .reduce((sum, item) => sum + (item.quantity || 0), 0);

    return Math.max(0, stock - alreadyAdded);
  }

  function isLotAlreadyAdded(lotId: string): boolean {
    if (lotId === TASTING_SELECT_VALUE) {
      return false;
    }
    return saleItems.some((item) => item.lot_id === lotId);
  }

  /**
   * Lots du sélecteur avec leur stock disponible : en cave, moins les réservations (sauf celles de
   * `saleId`, la vente modifiée). Relu à chaque ouverture du formulaire (le catalogue n'est lu
   * qu'une fois). Stock illisible : `stock` vaut null ; on ne peut plus
   * ajouter de bouteilles ni en augmenter, mais une vente reste modifiable (paiement…).
   */
  async function fetchLotsWithStock(saleId?: string): Promise<any[]> {
    const [list, counts] = await Promise.all([
      lots.length ? lots : fetchPickerLots(),
      Promise.all([fetchStockMap(), fetchReservedMap(saleId)]).catch((e) => {
        console.error(e);
        return null;
      }),
    ]);
    if (!counts) return list.map((v) => ({ ...v, stock: null, reserved: 0 }));
    const [stock, held] = counts;
    return list.map((v) => {
      const reserved = held.get(v.id) ?? 0;
      const onHand = stock.get(v.id) ?? 0;
      return { ...v, onHand, stock: Math.max(0, onHand - reserved), reserved };
    });
  }
  const hasUnknownStock = (list: any[]) => list.some((v) => v.stock == null);

  /* Chargements des modales : le dernier clic gagne (deux « Modifier » enchaînés…). */
  const formLoad = latestOnly((e) => (error = errorMessage(e)));
  const statusLoad = latestOnly((e) => (error = errorMessage(e)));

  /** Ouverture du formulaire de création (horodatage) : voir repeatedSale. */
  let createOpenedAt = 0;

  function showCreateForm() {
    editingSale = null;
    createOpenedAt = Date.now();
    resetForm();
    formOpen = true;
  }

  async function openCreateModal() {
    error = "";
    /* Stock relu : des ventes ont pu être payées depuis l'ouverture de la page. */
    const fresh = await formLoad.run(() => fetchLotsWithStock());
    if (!fresh) return;
    lots = fresh;
    showCreateForm();
  }

  async function openEditModal(row: any) {
    error = "";
    /* Vente et stock relus : ils ont pu bouger depuis l'ouverture de la page (autre onglet, assistant). */
    const loaded = await formLoad.run(() => Promise.all([fetchLotsWithStock(row.id), loadSaleItems(row.id), loadSale(row.id)]));
    if (!loaded) return;
    const [fresh, items, sale] = loaded;
    if (!sale || !isEditable("sale", sale.status)) {
      error = sale
        ? "Cette vente n’est plus en attente : elle ne se modifie plus. La liste a été mise à jour."
        : "Cette vente a été supprimée entre-temps. La liste a été mise à jour.";
      await refreshAll();
      return;
    }

    /* Bouteilles de cette vente promises aussi à une autre : elle garde les siennes, s'il y en a en cave. */
    const own = quantitiesByLot(items);
    lots = fresh.map((v) => (v.stock == null ? v : { ...v, stock: Math.max(v.stock, Math.min(v.onHand, own.get(v.id) ?? 0)) }));
    editingSale = sale;
    formData = {
      date: isoDateOnly(sale.date),
      customer_id: sale.customer_id || "",
      note: sale.note || "",
      global_discount:
        sale.global_discount != null && toNumber(sale.global_discount) > 0
          ? String(sale.global_discount)
          : "",
      global_discount_type:
        sale.global_discount_type === "percent" ? "percent" : "amount",
      payment_method: sale.payment_method ?? "",
      tasting_id: sale.tasting_id ?? "",
    };
    /* Le stock d'une ligne est lu dans lotById (liste tout juste relue). */
    saleItems = items.map((item: any) => ({
      lot: item.lot,
      lot_id: item.lot_id ?? null,
      quantity: item.quantity,
      /* Plafond si le stock est illisible : on peut revenir à la quantité enregistrée. */
      saved_quantity: item.quantity,
      price: toNumber(item.price),
      discount: toNumber(item.discount),
      discount_type: item.discount_type || null,
      note: item.note || (item.lot_id ? "" : TASTING_LINE_NOTE),
    }));
    resetLineInput();
    formOpen = true;
  }

  const loadSaleItems = (saleId: string) => fetchLineItems("sale", saleId, SALE_LINE_ITEMS_SELECT);

  /** Vente telle qu'elle est en base ; null si elle a été supprimée. */
  async function loadSale(saleId: string) {
    const { data, error: saleError } = await supabase.from("sale").select("*, customer (*)").eq("id", saleId).maybeSingle();
    if (saleError) throw new Error(saleError.message);
    return data;
  }

  function closeForm() {
    formOpen = false;
    editingSale = null;
    resetForm();
  }

  /** Paiements en ligne reçus (Stripe) ; une erreur de lecture n'empêche pas d'ouvrir le détail. */
  async function loadSalePayments(saleId: string) {
    const { data } = await supabase.from("payment").select("amount, date, outcome").eq("sale_id", saleId).order("date");
    return data ?? [];
  }

  async function openDetailsModal(sale: any) {
    error = "";
    const loaded = await formLoad.run(() => Promise.all([loadSaleItems(sale.id), loadSalePayments(sale.id)]));
    if (!loaded) return;
    [detailsSaleItems, detailsPayments] = loaded;
    detailsSale = sale;
    showDetailsModal = true;
  }

  function closeDetailsModal() {
    showDetailsModal = false;
    detailsSale = null;
    detailsSaleItems = [];
    detailsPayments = [];
  }

  /**
   * Mode de paiement changé depuis le détail, tant que la vente n'est pas payée (« En attente » ou
   * « Livrée ») : set_sale_payment_method refuse une vente payée, clôturée ou déjà facturée.
   */
  async function changePaymentMethod(select: HTMLSelectElement) {
    const sale = detailsSale;
    const method = select.value || null;
    error = "";
    savingPayment = true;
    const { error: methodError } = await supabase.rpc("set_sale_payment_method", {
      p_sale_id: sale.id,
      p_payment_method: method ?? "",
    });
    savingPayment = false;
    /* La modale a pu passer à une autre vente pendant l'appel : seule la liste est alors mise à jour. */
    const stillOpen = detailsSale?.id === sale.id;
    if (methodError) {
      if (stillOpen) {
        select.value = sale.payment_method ?? "";
        error = methodError.message;
      }
      return;
    }
    /* Objet neuf, sans proxy, pour la liste (comme updateSaleStatus). */
    const updated = { ...sale, payment_method: method };
    if (stillOpen) detailsSale = updated;
    sales = sales.map((s) => (s.id === sale.id ? updated : s));
  }

  async function downloadInvoice(saleId: string) {
    try {
      /* jsPDF n'est chargé qu'au moment de générer une facture. */
      const { downloadInvoicePdf } = await import("#lib/pdf/invoicePdf.ts");
      await downloadInvoicePdf(saleId);
    } catch (err) {
      error = `Erreur lors de la génération de la facture : ${errorMessage(err)}`;
      console.error(err);
    }
  }

  function resetForm() {
    formData = {
      date: todayIso(),
      customer_id: "",
      note: "",
      global_discount: "",
      global_discount_type: "amount",
      payment_method: "",
      tasting_id: tastingOnDate(todayIso()),
    };
    saleItems = [];
    resetLineInput();
  }

  /** Saisie d'une nouvelle ligne remise à zéro (type de remise : « montant » par défaut). */
  function resetLineInput() {
    selectedLotId = "";
    selectedQuantity = "";
    selectedPrice = "";
    selectedDiscount = "";
    selectedDiscountType = "amount";
  }

  function handleLotChange() {
    if (selectedLotId === TASTING_SELECT_VALUE) {
      selectedPrice = "";
      return;
    }
    if (selectedLotId) {
      const lot = lots.find((v) => v.id === selectedLotId);
      if (lot) selectedPrice = lot.price != null ? String(lot.price) : "";
    }
  }

  function addSaleItem() {
    /* Un prix à 0 est un prix (bouteille offerte) : seul un champ vide manque. */
    if (!selectedLotId || toNumberOrNull(selectedQuantity) == null || toNumberOrNull(selectedPrice) == null) {
      error = LINE_INCOMPLETE;
      return;
    }

    const discountVal = toNumber(selectedDiscount);
    if (discountVal > 0 && !selectedDiscountType) {
      error = "Choisissez un type de remise (montant ou %).";
      return;
    }

    const quantity = parseInt(String(selectedQuantity), 10);
    if (!Number.isFinite(quantity) || quantity < 1) {
      error = "Quantité invalide";
      return;
    }

    const discountError = lineDiscountError({
      price: selectedPrice,
      quantity,
      discount: discountVal,
      discount_type: selectedDiscountType,
    });
    if (discountError) {
      error = discountError;
      return;
    }

    /* Ligne dégustation : sans lot ni contrôle de stock. */
    const tasting = selectedLotId === TASTING_SELECT_VALUE;
    let lot: any = null;
    if (!tasting) {
      const availableStock = getAvailableStock(selectedLotId);
      if (availableStock == null) {
        error = "Stock indisponible : impossible d’ajouter des bouteilles pour l’instant.";
        return;
      }
      if (quantity > availableStock) {
        error = `Stock insuffisant. Stock disponible: ${availableStock}${reservedNote(lotById.get(selectedLotId))}`;
        return;
      }
      lot = lots.find((v) => v.id === selectedLotId);
      if (!lot) return;
    }

    saleItems = [
      ...saleItems,
      {
        lot,
        lot_id: tasting ? null : selectedLotId,
        quantity,
        price: toNumber(selectedPrice),
        discount: discountVal,
        discount_type: discountVal > 0 ? selectedDiscountType || null : null,
        note: tasting ? TASTING_LINE_NOTE : "",
      },
    ];
    resetLineInput();
    error = "";
  }

  function removeSaleItem(index: number) {
    saleItems = saleItems.filter((_, i) => i !== index);
    // Réinitialise le select (évite bug navigateur quand une option repasse de disabled → enabled)
    selectedLotId = "";
  }

  /**
   * Même client et même total qu'une vente toute récente (règle de l'assistant, src/lib/mcp.ts) ou créée
   * depuis l'ouverture du formulaire : une réponse perdue (réseau mobile) fait enregistrer deux fois.
   */
  async function repeatedSale(customerId: string, totalPrice: number): Promise<boolean> {
    const since = new Date(Math.min(Date.now() - REPEAT_MINUTES * 60_000, createOpenedAt)).toISOString();
    const { data, error: readError } = await supabase
      .from("sale")
      .select("total_price")
      .eq("customer_id", customerId)
      .gte("created_at", since);
    if (readError) throw new Error(readError.message);
    return data.some((s) => toNumber(s.total_price) === totalPrice);
  }

  /* Un refus s'affiche en haut du formulaire : on l'amène à l'écran. */
  const submitForm = () => saveForm().finally(() => revealError("sale-form"));
  const addItem = () => {
    addSaleItem();
    revealError("sale-form");
  };

  /** Création ou modification (selon `editingSale`) de la vente et de ses lignes. */
  async function saveForm() {
    if (saving) return;
    if (selectedLotId || toNumberOrNull(selectedQuantity) != null) {
      error = LINE_NOT_ADDED;
      return;
    }
    if (!formData.customer_id || saleItems.length === 0) {
      error = "Le client et au moins un article sont obligatoires";
      return;
    }

    const gGlobal = toNumber(formData.global_discount);
    if (
      gGlobal > 0 &&
      formData.global_discount_type === "percent" &&
      gGlobal > 100
    ) {
      error = "La ristourne globale en pourcentage ne peut pas dépasser 100 %.";
      return;
    }
    /* Une vente reprise peut contenir une ligne saisie avant ce contrôle : la base la refuserait. */
    const badLine = saleItems.find((item) => lineDiscountError(item));
    if (badLine) {
      error = `${saleItemDescription(badLine)} : ${lineDiscountError(badLine)} Retirez la ligne et ajoutez-la de nouveau.`;
      return;
    }
    if (gGlobal > 0 && formData.global_discount_type === "amount" && gGlobal > itemsSubtotal(saleItems)) {
      error = "La ristourne globale dépasse le sous-total de la vente.";
      return;
    }

    const saleData = {
      date: formData.date,
      customer_id: formData.customer_id,
      total_price: total,
      note: formData.note || null,
      global_discount: gGlobal > 0 ? gGlobal : null,
      global_discount_type: gGlobal > 0 ? formData.global_discount_type : null,
      payment_method: formData.payment_method?.trim()
        ? formData.payment_method.trim()
        : null,
      tasting_id: formData.tasting_id || null,
    };

    saving = true;
    try {
      if (!editingSale && (await repeatedSale(saleData.customer_id, saleData.total_price))) {
        const again = await askStatus({
          title: "Enregistrer une seconde vente ?",
          message: `Une vente de ${formatEUR(saleData.total_price)} vient déjà d’être enregistrée pour ce client. Si c’est la même, annulez puis fermez le formulaire : elle est dans la liste.`,
          confirmLabel: "Oui, enregistrer une seconde vente",
        });
        if (!again) {
          error = "";
          await refreshAll();
          return;
        }
      }

      /* Vente et lignes enregistrées ensemble (fonction SQL save_sale) : tout ou rien. */
      const { error: saveError } = await supabase.rpc("save_sale", {
        p_sale_id: editingSale?.id ?? NEW_ROW,
        p_sale: saleData,
        p_items: saleItems.map((item) => ({
          lot_id: item.lot_id ?? null,
          quantity: item.quantity,
          price: toNumber(item.price),
          discount: toNumber(item.discount) > 0 ? toNumber(item.discount) : null,
          discount_type: item.discount_type || null,
          note: item.note || null,
        })),
      });

      if (saveError) {
        error = saveError.message;
        return;
      }

      error = "";
      closeForm();
      await refreshAll();
      refreshCounts();
    } catch (e) {
      error = errorMessage(e);
    } finally {
      saving = false;
    }
  }

  /** Alerte si le stock ne couvre pas la vente : elle passe quand même (le stock devient négatif). */
  async function stockWarning(saleId: string): Promise<string | null> {
    try {
      const items = await loadSaleItems(saleId);
      const lotIds = [...quantitiesByLot(items).keys()];
      if (!lotIds.length) return null;
      const short = stockShortages(items, await fetchStockMap(lotIds));
      if (!short.length) return null;
      const missing = short.map(
        (s) =>
          `il manque ${bottlesLabel(s.missing)} de ${saleItemDescription(items.find((i) => i.lot_id === s.lotId))} (${s.inStock} en stock, ${s.quantity} dans la vente)`,
      );
      return `Attention : ${missing.join(" ; ")}. Si vous continuez, le stock deviendra négatif.`;
    } catch (e) {
      console.error(e);
      return "Attention : stock illisible pour l’instant, impossible de vérifier qu’il suffit.";
    }
  }

  /**
   * Changement de statut. Les règles (transitions permises, mode de paiement obligatoire), le
   * déstockage et le numéro de facture sont appliqués par la fonction SQL set_sale_status, en une
   * transaction ; ici, seulement les confirmations et un rappel du mode de paiement avant de demander.
   */
  async function updateSaleStatus(sale: any, newStatus: string): Promise<boolean> {
    const currentStatus = sale.status;
    if (currentStatus === newStatus) {
      return true;
    }

    /* En attente, la vente n'a pas encore sorti son stock : le changement le débite. */
    const stockHint = currentStatus === "pending" ? "Le stock sera débité (hors lignes dégustation)." : "";

    /* Vente relue en base : mode de paiement et date ont pu changer ailleurs depuis le chargement de la page.
       Une autre vente choisie pendant la lecture la remplace : une seule fenêtre s'ouvre, la dernière demandée. */
    const loaded = await statusLoad.run(() =>
      Promise.all([
        currentStatus === "pending" ? stockWarning(sale.id) : null,
        newStatus === "paid" || newStatus === "closed"
          ? supabase.from("sale").select("date, invoice_number, payment_method").eq("id", sale.id).single()
          : null,
      ]),
    );
    if (!loaded) return false;
    const [shortage, saleRes] = loaded;
    const warnings: string[] = shortage ? [shortage] : [];

    /* Mode de paiement manquant : demandé ici, la facture en a besoin (une vente livrée n'est plus modifiable). */
    let paymentMethod: string | null = null;
    /** Vente concernée, rappelée avec sa date : le numéro de facture suit son année. */
    const hint = (date: string) => `Vente du ${formatDate(date)}, ${customerName(sale)}, ${formatEUR(sale.total_price)}.`;
    let saleHint = hint(sale.date);
    if (saleRes) {
      const { data: fresh, error: freshError } = saleRes;
      if (freshError) {
        error = freshError.message;
        return false;
      }
      saleHint = hint(fresh.date);
      const yearWarning = saleYearWarning(fresh, todayIso());
      if (yearWarning) warnings.unshift(yearWarning);
      if (!String(fresh?.payment_method ?? "").trim()) {
        paymentMethod = await askPaymentMethod(
          newStatus === "paid"
            ? {
                action: "Marquer comme payée",
                note: [saleHint, "Un numéro de facture sera attribué si besoin.", stockHint].filter(Boolean).join(" "),
                warnings,
              }
            : { action: "Clôturer et facturer", note: `${saleHint} Elle ne pourra plus être modifiée ni changer de statut.`, warnings },
        );
        if (!paymentMethod) return false;
      }
    }

    const question: StatusAsk | null =
      newStatus === "closed"
        ? { title: "Clôturer cette vente ?", message: `${saleHint} Elle ne pourra plus être modifiée ni changer de statut.`, confirmLabel: "Oui, clôturer" }
        : newStatus === "delivered"
          ? {
              title: "Marquer cette vente comme livrée ?",
              /* Depuis « Payée », set_sale_status ne crée aucun mouvement : le stock est déjà sorti. */
              message: `${saleHint} ${stockHint || "Le stock a déjà été débité au paiement : il ne change pas."}`,
              confirmLabel: "Oui, marquer comme livrée",
            }
          : newStatus === "paid"
            ? {
                title: "Marquer cette vente comme payée ?",
                message: [saleHint, stockHint, "Un numéro de facture sera attribué si besoin."].filter(Boolean).join(" "),
                confirmLabel: "Oui, marquer comme payée",
              }
            : null;
    /* La fenêtre du mode de paiement vaut confirmation. */
    if (question && !paymentMethod && !(await askStatus({ ...question, warnings }))) {
      return false;
    }

    const { data: invoiceNumber, error: statusError } = await supabase.rpc("set_sale_status", {
      p_sale_id: sale.id,
      p_status: newStatus,
      p_payment_method: paymentMethod ?? undefined,
    });

    if (statusError) {
      error = statusError.message;
      return false;
    }

    /* Objet neuf pour la ligne : la liste ($derived, sans proxy) ne suit pas les mutations. */
    sales = sales.map((s) =>
      s.id === sale.id
        ? { ...s, status: newStatus, invoice_number: invoiceNumber, payment_method: paymentMethod ?? s.payment_method }
        : s,
    );

    return true;
  }

  /* Confirmation d'un changement de statut : résolue à true si on confirme, false si on annule. */
  type StatusAsk = { title: string; message: string; confirmLabel: string; warnings?: string[] };
  let statusPrompt = $state<(StatusAsk & { resolve: (ok: boolean) => void }) | null>(null);
  let statusConfirmOpen = $state(false);
  function askStatus(ask: StatusAsk): Promise<boolean> {
    statusPrompt?.resolve(false);
    statusConfirmOpen = true;
    return new Promise((resolve) => (statusPrompt = { ...ask, resolve }));
  }
  /* La demande reste en place après réponse : les textes ne changent pas pendant la fermeture. */
  function answerStatus(ok: boolean) {
    statusPrompt?.resolve(ok);
    statusConfirmOpen = false;
  }

  /* Fenêtre « Mode de paiement » : résolue par le choix, ou null si on annule. Elle vaut confirmation. */
  type PaymentAsk = { action: string; note: string; warnings: string[] };
  let paymentPrompt = $state<(PaymentAsk & { resolve: (method: string | null) => void }) | null>(null);
  let paymentChoice = $state("");
  function askPaymentMethod(ask: PaymentAsk): Promise<string | null> {
    paymentPrompt?.resolve(null);
    paymentChoice = "";
    return new Promise((resolve) => (paymentPrompt = { ...ask, resolve }));
  }
  function answerPayment(method: string | null) {
    paymentPrompt?.resolve(method);
    paymentPrompt = null;
  }

  /** Appelée après confirmation via le ConfirmDialog. */
  async function deleteSale(id: string) {
    const sale = sales.find((s) => s.id === id);
    if (sale && !isEditable("sale", sale.status)) {
      error = "Seules les ventes en attente peuvent être supprimées.";
      return;
    }

    /* Filtrée sur « En attente » : une vente passée entre-temps ailleurs (stock déjà sorti) n'est pas supprimée. */
    const { data: deleted, error: deleteError } = await supabase
      .from("sale")
      .delete()
      .eq("id", id)
      .eq("status", "pending")
      .select("id");

    if (deleteError || !deleted?.length) {
      error = deleteError?.message ?? "Seules les ventes en attente peuvent être supprimées.";
      return;
    }

    error = "";
    await refreshAll();
    refreshCounts();
  }

  /* ——— Dégustations (lien vente ↔ dégustation) ——— */
  let tastings = $state<{ id: string; name: string | null; date: string }[]>([]);
  async function loadTastings() {
    const { data } = await supabase.from("tasting").select("id, name, date").order("date", { ascending: false });
    tastings = data || [];
  }
  /** Dégustation unique ayant lieu à cette date (sinon chaîne vide). */
  function tastingOnDate(date: string): string {
    const same = tastings.filter((t) => t.date === date);
    return same.length === 1 ? same[0].id : "";
  }
  function tastingLabel(id: string | null | undefined): string {
    const t = id ? tastingById.get(id) : undefined;
    return t ? `${t.name || "Dégustation"} · ${formatDate(t.date)}` : "";
  }
  /* Nouvelle vente : la dégustation suit la date tant qu'on ne l'a pas choisie à la main. */
  let tastingTouched = $state(false);
  let lastDate = $state("");
  let tastingFilter = $state("");

  /* ——— Interface (refonte) : filtres, menus, confirmation ——— */
  type Tab = "all" | SaleStatus;
  const TABS: { key: Tab; label: string }[] = [
    { key: "all", label: "Toutes" },
    ...(Object.keys(STATUS_META) as SaleStatus[]).map((key) => ({ key, label: STATUS_META[key].plural })),
  ];
  let tab = $state<Tab>("all");
  let search = $state("");
  let period = $state("all");

  function customerName(s: any): string {
    return s?.customer ? `${s.customer.first_name} ${s.customer.last_name}`.trim() : "—";
  }

  /* Changement de statut depuis le badge (mêmes transitions que l'ancien sélecteur). */
  function saleStatusItems(sale: any): MenuItem[] {
    return statusMenuItems("sale", sale.status, (next) => changeStatus(sale, next));
  }
  async function changeStatus(sale: any, next: string) {
    error = "";
    if (await updateSaleStatus(sale, next)) refreshCounts();
  }

  function rowItems(sale: any): MenuItem[] {
    const st = sale.status;
    const items: MenuItem[] = [];
    if (st === "closed" || st === "cancelled") {
      items.push({ label: "Voir le détail", icon: IconEye, onSelect: () => openDetailsModal(sale) });
      if (st === "closed") {
        items.push({ label: "Télécharger la facture", icon: IconDownload, onSelect: () => downloadInvoice(sale.id) });
      }
      return items;
    }
    items.push({ label: "Ouvrir", icon: IconEye, onSelect: () => openDetailsModal(sale) });
    /* Payée ou livrée, la vente a sorti son stock : elle est figée (save_sale le refuse aussi). */
    if (isEditable("sale", st)) items.push({ label: "Modifier", icon: IconPencil, onSelect: () => openEditModal(sale) });
    items.push(...saleStatusItems(sale));
    if (isPayableOnline(sale)) items.push({ label: "Lien de paiement", icon: IconEuro, onSelect: () => (paymentLinkSale = sale) });
    if (isEditable("sale", st)) {
      items.push({ label: "Supprimer…", icon: IconTrash, danger: true, separator: true, onSelect: () => askDelete(sale) });
    }
    return items;
  }

  function openRow(sale: any, e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (t.closest("button, a, input, select, [role=menu]")) return;
    openDetailsModal(sale);
  }

  let deleteTarget = $state<any>(null);
  let confirmOpen = $state(false);
  let deleting = $state(false);
  function askDelete(sale: any) {
    deleteTarget = sale;
    confirmOpen = true;
  }
  async function confirmDelete() {
    if (!deleteTarget) return;
    deleting = true;
    await deleteSale(deleteTarget.id);
    deleting = false;
    confirmOpen = false;
  }

  function setItemQuantity(index: number, q: number) {
    saleItems = saleItems.map((it, i) => (i === index ? { ...it, quantity: q } : it));
  }

  let customerHint = $state("");
  let hintFor = $state("");
  async function loadCustomerHint(id: string) {
    hintFor = id;
    customerHint = "";
    const own = sales.filter((s) => s.customer_id === id && s.status !== "cancelled");
    const last = own.map((s) => String(s.date)).sort().pop();
    const { data } = await supabase
      .from("sale_item")
      .select("quantity, sale_id, lot ( product ( product_type ( name, kind ) ) )")
      .in("sale_id", own.map((s) => s.id).slice(0, 100));
    /* Robes du vin seulement : « Aime les huiles » n'aide pas à conseiller un vin. */
    const fav = robePreference(((data || []) as any[]).map((it) => ({ type: it.lot?.product?.product_type, qty: it.quantity || 0 }))).favorite;
    if (hintFor !== id) return;
    customerHint = [
      fav ? `Aime les ${styleByKey(fav).label.toLowerCase()}s` : "",
      last ? `dernier achat le ${formatDate(last)}` : "premier achat",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function clearCustomer() {
    formData.customer_id = "";
    hintFor = "";
    customerHint = "";
  }
  let stockUnknown = $derived(hasUnknownStock(lots));
  let total = $derived(saleTotal(saleItems, formData.global_discount, formData.global_discount_type));
  let tastingById = $derived(new Map(tastings.map((t) => [t.id, t])));
  $effect.pre(() => {
    if (!formOpen) tastingTouched = false;
  });
  $effect.pre(() => {
    if (formOpen && !editingSale && formData.date !== lastDate) {
      lastDate = formData.date;
      if (!tastingTouched) formData.tasting_id = untrack(() => tastingOnDate(formData.date));
    }
  });
  let years = $derived([...new Set(sales.map((s) => String(s.date).slice(0, 4)))].sort().reverse());
  let periodSales = $derived(sales
    .filter((s) => period === "all" || String(s.date).startsWith(period))
    .filter((s) => !tastingFilter || (tastingFilter === "none" ? !s.tasting_id : s.tasting_id === tastingFilter)));
  let tabItems = $derived(TABS.map((t) => ({
    ...t,
    count: t.key === "all" ? periodSales.length : periodSales.filter((s) => s.status === t.key).length,
  })));
  const SORT_VALUES = { ...SALE_SORT_VALUES, customer: (s: any) => (s.customer ? customerName(s) : null) };
  /* Par défaut, la plus récente d'abord (ordre du chargement). */
  let sort = $state<SortState<keyof typeof SORT_VALUES>>({ key: "date", dir: "desc" });
  let visibleSales = $derived(sortedBy(periodSales
    .filter((s) => tab === "all" || s.status === tab)
    .filter((s) => {
      const q = fold(search.trim());
      if (!q) return true;
      const c = s.customer || {};
      return fold(`${c.first_name ?? ""} ${c.last_name ?? ""} ${c.company_name ?? ""} ${s.invoice_number ?? ""}`).includes(q);
    }), sort, SORT_VALUES));
  let pendingCount = $derived(sales.filter((s) => s.status === "pending").length);
  let subtitle = $derived(`${salesLabel(periodSales.length)}${period === "all" ? "" : ` en ${period}`} · ${pendingCount} en attente de paiement`);
  let grossTotal = $derived(Math.round(
    saleItems.reduce((sum, it) => sum + toNumber(it.price) * (parseInt(String(it.quantity ?? 0), 10) || 0), 0) * 100,
  ) / 100);
  let discountsTotal = $derived(Math.max(0, Math.round((grossTotal - total) * 100) / 100));
  let bottleCount = $derived(saleItems.reduce((n, it) => n + (it.lot_id ? parseInt(String(it.quantity), 10) || 0 : 0), 0));
  let lotById = $derived(new Map(lots.map((v) => [v.id, v])));
  /* Client choisi : puce + aide (goûts, dernier achat). */
  let selectedCustomer = $derived(customers.find((c) => c.id === formData.customer_id) ?? null);
  $effect.pre(() => {
    const id = formData.customer_id;
    if (formOpen && id && id !== hintFor) untrack(() => void loadCustomerHint(id));
  });
</script>

<svelte:head>
  <title>Ventes - Gestion</title>
</svelte:head>

<ManagePageShell title="Ventes" {subtitle}>
  {#snippet actions()}
      <Button variant="primary" onclick={openCreateModal}>
        <IconPlus size={18} strokeWidth={1.75} /> <span class="label-long">Nouvelle vente</span><span class="label-short">Nouvelle</span>
      </Button>
  {/snippet}

  {#snippet tabs()}
      <Tabs label="Filtrer par statut" items={tabItems} bind:value={tab} />
  {/snippet}

  {#if error}
    <div class="error-message" role="alert">{error}</div>
  {/if}

  <div class="toolbar">
    <label class="search">
      <span class="sr-only">Rechercher un client ou un n° de facture</span>
      <IconSearch size={16} strokeWidth={1.75} aria-hidden="true" />
      <input class="ui-control" type="search" placeholder="Client, n° de facture…" bind:value={search} />
    </label>
    <div class="period">
      <Select bind:value={tastingFilter} ariaLabel="Dégustation">
        <option value="">Toutes les dégustations</option>
        <option value="none">Hors dégustation</option>
        {#each tastings as t}
          <option value={t.id}>{t.name || "Dégustation"} · {formatDate(t.date)}</option>
        {/each}
      </Select>
    </div>
    <div class="period">
      <Select bind:value={period} ariaLabel="Période">
        <option value="all">Toutes les périodes</option>
        {#each years as y}
          <option value={y}>Toute l’année {y}</option>
        {/each}
      </Select>
    </div>
  </div>

  {#if loading}
    <Spinner />
  {:else if sales.length === 0}
    <div class="empty-card">
      <EmptyState icon={IconReceipt} title="Aucune vente pour l’instant" text="Créez la première vente : elle sera enregistrée « En attente ».">
        <Button onclick={openCreateModal}>Créer la première vente</Button>
      </EmptyState>
    </div>
  {:else if visibleSales.length === 0}
    <div class="empty-card">
      <EmptyState icon={IconSearch} title="Aucune vente ne correspond" text="Essayez un autre statut, une autre période ou une autre recherche." compact />
    </div>
  {:else}
    <!-- Ordinateur : tableau -->
    <div class="desktop-only">
      <DataTable caption="Liste des ventes">
        <thead>
          <tr>
            <SortHeader column="date" label="Date" firstDir="desc" bind:sort />
            <SortHeader column="customer" label="Client" bind:sort />
            <SortHeader column="status" label="Statut" bind:sort />
            <SortHeader column="total" label="Montant" num bind:sort />
            <th scope="col" class="col-actions"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each visibleSales as sale (sale.id)}
            <tr class="is-clickable" onclick={(e) => openRow(sale, e)}>
              <td>{formatDate(sale.date)}</td>
              <td>
                <button type="button" class="link-cell" onclick={() => openDetailsModal(sale)}>{customerName(sale)}</button>
                {#if sale.customer?.company_name}<span class="t-muted">&nbsp;· {sale.customer.company_name}</span>{/if}
                {#if sale.tasting_id}<span class="tasting-tag" title={tastingLabel(sale.tasting_id)}><IconGlasses size={12} strokeWidth={1.75} aria-hidden="true" />{tastingById.get(sale.tasting_id)?.name || "Dégustation"}</span>{/if}
              </td>
              <td>
                <StatusMenuBadge status={sale.status} onselect={(next) => changeStatus(sale, next)} />
              </td>
              <td class="num">
                {#if sale.status === "cancelled"}
                  <span class="t-caption">hors CA</span> <s class="t-muted">{formatEUR(sale.total_price)}</s>
                {:else}
                  <strong>{formatEUR(sale.total_price)}</strong>
                {/if}
              </td>
              <td class="col-actions">
                <RowMenu items={rowItems(sale)} label="Actions pour la vente de {customerName(sale)}" />
              </td>
            </tr>
          {/each}
        </tbody>
      </DataTable>
    </div>

    <!-- Mobile : cartes empilées -->
    <ul class="cards mobile-only">
      {#each visibleSales as sale (sale.id)}
        <li class="sale-card">
          <button type="button" class="sale-card-main" onclick={() => openDetailsModal(sale)}>
            <span class="sc-top">
              <strong class="sc-name">{customerName(sale)}{sale.customer?.company_name ? ` (${sale.customer.company_name})` : ""}</strong>
              {#if sale.status === "cancelled"}
                <s class="t-muted">{formatEUR(sale.total_price)}</s>
              {:else}
                <strong>{formatEUR(sale.total_price)}</strong>
              {/if}
            </span>
            <span class="sc-bottom">
              <StatusBadge status={sale.status} />
              <span class="t-muted">{formatDate(sale.date)}</span>
            </span>
          </button>
          <RowMenu items={rowItems(sale)} label="Actions pour la vente de {customerName(sale)}" />
        </li>
      {/each}
    </ul>
  {/if}
</ManagePageShell>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Supprimer cette vente ?"
  busy={deleting}
  message={deleteTarget
    ? `La vente du ${formatDate(deleteTarget.date)} à ${customerName(deleteTarget)} (${formatEUR(deleteTarget.total_price)}) sera définitivement supprimée, avec ses articles. Le stock n’est pas modifié : une vente en attente ne l’a pas encore débité.`
    : ""}
  onconfirm={confirmDelete}
/>

<ConfirmDialog
  bind:open={statusConfirmOpen}
  title={statusPrompt?.title}
  message={statusPrompt?.message}
  confirmLabel={statusPrompt?.confirmLabel}
  tone="primary"
  onconfirm={() => answerStatus(true)}
  oncancel={() => answerStatus(false)}
>
  {@render askWarnings(statusPrompt?.warnings)}
</ConfirmDialog>

<!-- En <span> : ConfirmDialog les place dans son paragraphe. -->
{#snippet askWarnings(warnings: string[] | undefined)}
  {#if warnings?.length}
    <span class="ask-warnings" role="alert">
      {#each warnings as warning}<span class="warning-message">{warning}</span>{/each}
    </span>
  {/if}
{/snippet}

{#snippet paymentOptions(empty: string)}
  <option value="">{empty}</option>
  {#each PAYMENT_METHOD_OPTIONS as opt}
    <option value={opt.value}>{opt.label}</option>
  {/each}
{/snippet}

<Modal open={!!paymentPrompt} title="Mode de paiement" maxWidth={440} onclose={() => answerPayment(null)}>
  <Field id="paid-payment" label="Mode de paiement" help={paymentPrompt?.note}>
    {#snippet children({ describedby })}
      <Select id="paid-payment" bind:value={paymentChoice} {describedby}>
        {@render paymentOptions("Choisir…")}
      </Select>
    {/snippet}
  </Field>
  {@render askWarnings(paymentPrompt?.warnings)}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => answerPayment(null)}>Annuler</Button>
    <Button variant="primary" disabled={!paymentChoice} onclick={() => answerPayment(paymentChoice)}>{paymentPrompt?.action}</Button>
  {/snippet}
</Modal>

<!-- Création / modification -->
<Modal open={formOpen} title={editingSale ? "Modifier la vente" : "Nouvelle vente"} maxWidth={820} onclose={closeForm}>
  {#snippet titleExtra()}
    {#if editingSale}
      <StatusBadge status="pending" />
    {:else}
      <span class="will-be"><IconClock size={14} strokeWidth={1.75} aria-hidden="true" /> Sera créée « En attente »</span>
    {/if}
  {/snippet}

  <form id="sale-form" class="sale-form" onsubmit={preventDefault(submitForm)}>
    {#if error && formOpen}
      <div class="error-message" role="alert">{error}</div>
    {/if}
    {#if stockUnknown && formOpen}
      <div class="error-message" role="alert">Stock indisponible : impossible d’ajouter des bouteilles pour l’instant.</div>
    {/if}

    <div class="ui-grid-2">
      <Field id="sale-date" label="Date" required>
        <input id="sale-date" class="ui-control" type="date" bind:value={formData.date} required />
      </Field>

      <Field id="sale-customer" label="Client" required>
        {#if selectedCustomer}
          <div class="chip">
            <span class="chip-avatar" aria-hidden="true">{initials(selectedCustomer.first_name, selectedCustomer.last_name)}</span>
            <span class="chip-name">
              <strong>{selectedCustomer.first_name} {selectedCustomer.last_name}</strong>{#if selectedCustomer.city}<span class="t-muted">&nbsp;· {selectedCustomer.city}</span>{/if}
            </span>
            <IconButton label="Changer de client" onclick={clearCustomer}><IconX size={16} strokeWidth={1.75} /></IconButton>
          </div>
          <p class="t-caption hint">
            {customerHint}{customerHint ? " · " : ""}<a href="/manage/customers/{selectedCustomer.id}" target="_blank" rel="noopener noreferrer">voir la fiche</a>
          </p>
        {:else}
          <CustomerAutocomplete id="sale-customer" bind:value={formData.customer_id} customers={customers} placeholder="Rechercher un client…" />
        {/if}
      </Field>
    </div>

    <section class="items" aria-labelledby="items-title">
      <div class="items-head">
        <h3 id="items-title" class="t-label">Articles <span class="req" aria-hidden="true">*</span></h3>
        {#if saleItems.length}
          <span class="t-caption">{saleItems.length} ligne{saleItems.length > 1 ? "s" : ""} · {bottleCount} bt.</span>
        {/if}
      </div>

      <div class="items-box">
        {#if saleItems.length === 0}
          <EmptyState title="Aucun article ajouté" text="Cherchez un produit ci-dessous, puis « Ajouter »." compact />
        {:else}
          <div class="items-scroll">
            <table class="ui-table items-table">
              <thead>
                <tr>
                  <th scope="col">Produit</th>
                  <th scope="col">Quantité</th>
                  <th scope="col" class="num">Prix unit.</th>
                  <th scope="col" class="num">Remise</th>
                  <th scope="col" class="num">Total</th>
                  <th scope="col"><span class="sr-only">Retirer</span></th>
                </tr>
              </thead>
              <tbody>
                {#each saleItems as item, index}
                  {const v = $derived(lotById.get(item.lot_id) ?? item.lot)}
                  <!-- Stock du lot ; null pour une ligne dégustation ou un stock illisible. -->
                  {const stock = $derived(item.lot_id ? (v?.stock ?? null) : null)}
                  {const qty = $derived(parseInt(String(item.quantity), 10) || 1)}
                  <tr>
                    <td>
                      <span class="product-cell">
                        {#if item.lot_id}
                          <StyleDot type={v?.product?.product_type} />
                        {/if}
                        <span class="product-name">
                          {#if item.lot_id && v?.product}
                            <strong>{lotShortLabel(v)}</strong>
                            <span class="t-caption">{v.product.producer?.name ?? ""}</span>
                          {:else}
                            <strong>{saleItemDescription(item)}</strong>
                          {/if}
                        </span>
                      </span>
                    </td>
                    <td>
                      <Stepper
                        value={qty}
                        min={1}
                        max={item.lot_id ? (stock ?? item.saved_quantity ?? qty) : 9999}
                        label="Quantité de {saleItemDescription(item)}"
                        onchange={(q) => setItemQuantity(index, q)}
                      />
                      {#if stock != null && qty >= stock}
                        <p class="t-caption t-warn stock-warn">Dernières bouteilles en stock</p>
                      {/if}
                    </td>
                    <td class="num">{formatEUR(toNumber(item.price))}</td>
                    <td class="num">
                      {lineDiscountLabel(item)}
                    </td>
                    <td class="num"><strong>{formatEUR(lineTotal(item))}</strong></td>
                    <td class="col-actions">
                      <IconButton label="Retirer {saleItemDescription(item)}" onclick={() => removeSaleItem(index)}>
                        <IconTrash size={18} strokeWidth={1.75} />
                      </IconButton>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}

        <div class="add-row">
          <div class="add-lot">
            <label class="t-label" for="sale-add-product">Ajouter un produit</label>
            <LotAutocomplete
              id="sale-add-product"
              bind:value={selectedLotId}
              {lots}
              tastingValue={TASTING_SELECT_VALUE}
              {getAvailableStock}
              {isLotAlreadyAdded}
              formatLabel={getProductDisplayNameWithStock}
              onchange={handleLotChange}
            />
          </div>
          <label class="add-qty">
            <span class="t-label">Qté</span>
            <input class="ui-control" type="number" min="1" inputmode="numeric" bind:value={selectedQuantity} placeholder="1" />
          </label>
          <label class="add-price">
            <span class="t-label">Prix unit.</span>
            <input class="ui-control num-input" type="number" step="0.01" min="0" inputmode="decimal" bind:value={selectedPrice} placeholder="0,00" />
          </label>
          <div class="add-discount">
            <span class="t-label">Remise</span>
            <AmountTypeInput bind:amount={selectedDiscount} bind:type={selectedDiscountType} ariaLabel="Remise sur la ligne" />
          </div>
          <div class="add-btn">
            <Button onclick={addItem}><IconPlus size={16} strokeWidth={1.75} /> Ajouter</Button>
          </div>
        </div>
      </div>
    </section>

    <div class="ui-grid-2">
      <Field id="sale-payment" label="Mode de paiement" help="Sinon, demandé au passage en « Payée ».">
        {#snippet children({ describedby })}
          <Select id="sale-payment" bind:value={formData.payment_method} {describedby}>
            {@render paymentOptions("— Non renseigné —")}
          </Select>
        {/snippet}
      </Field>

      <Field id="sale-global-discount" label="Ristourne globale" optional help="Sur le sous-total, après les remises par article." >
        {#snippet children({ describedby })}
                <AmountTypeInput
            id="sale-global-discount"
            {describedby}
            bind:amount={formData.global_discount}
            bind:type={formData.global_discount_type}
            amountLabel="Montant (€)"
            percentLabel="Pourcentage (%)"
          />
                      {/snippet}
            </Field>
    </div>

    <Field id="sale-tasting" label="Dégustation" optional help="Proposée automatiquement quand une dégustation a lieu à la date de la vente.">
      {#snippet children({ describedby })}
        <Select id="sale-tasting" bind:value={formData.tasting_id} {describedby} onchange={() => (tastingTouched = true)}>
          <option value="">— Aucune —</option>
          {#each tastings as t}
            <option value={t.id}>{t.name || "Dégustation"} · {formatDate(t.date)}</option>
          {/each}
        </Select>
      {/snippet}
    </Field>

    <Field id="sale-note" label="Note">
      <textarea id="sale-note" class="ui-control" rows="2" placeholder="Visible uniquement par vous" bind:value={formData.note}></textarea>
    </Field>
  </form>

  {#snippet footer()}
      <div class="totals" aria-live="polite">
        <span>Sous-total <strong>{formatEUR(grossTotal)}</strong></span>
        <span>Remises <strong>{formatEUR(discountsTotal)}</strong></span>
        <span class="grand">Total <strong>{formatEUR(total)}</strong></span>
      </div>
      <Button variant="ghost" onclick={closeForm}>Annuler</Button>
      <Button variant="primary" type="submit" disabled={saving} onclick={submitForm}>Enregistrer la vente</Button>
  {/snippet}
</Modal>

<!-- Détail -->
<Modal open={showDetailsModal} title="Détail de la vente" maxWidth={720} onclose={closeDetailsModal}>
  {#snippet titleExtra()}
    {#if detailsSale}<StatusBadge status={detailsSale.status} />{/if}
  {/snippet}
  {#if detailsSale}
    {#if error}
      <div class="error-message" role="alert">{error}</div>
    {/if}
    <dl class="ui-facts">
      <div><dt>Date</dt><dd>{formatDate(detailsSale.date)}</dd></div>
      <div>
        <dt>Client</dt>
        <dd>
          <a href="/manage/customers/{detailsSale.customer_id}">{customerName(detailsSale)}</a>{#if detailsSale.customer?.company_name}<span class="t-muted">&nbsp;· {detailsSale.customer.company_name}</span>{/if}
        </dd>
      </div>
      <div><dt>Facture</dt><dd>{detailsSale.invoice_number || "—"}</dd></div>
      {#if canChangePaymentMethod(detailsSale)}
        <div>
          <dt><label for="details-payment">Mode de paiement</label></dt>
          <dd>
            <Select id="details-payment" value={detailsSale.payment_method ?? ""} disabled={savingPayment} onchange={(e) => changePaymentMethod(e.currentTarget)}>
              {@render paymentOptions("— Non renseigné —")}
            </Select>
          </dd>
        </div>
      {:else}
        <div><dt>Mode de paiement</dt><dd>{paymentMethodLabel(detailsSale.payment_method)}</dd></div>
      {/if}
      {#if detailsSale.tasting_id}
        <div><dt>Dégustation</dt><dd><a href="/manage/tastings/{detailsSale.tasting_id}/live">{tastingLabel(detailsSale.tasting_id)}</a></dd></div>
      {/if}
      {#if detailsSale.note}
        <div class="wide"><dt>Note</dt><dd>{detailsSale.note}</dd></div>
      {/if}
      {#if detailsPayments.length}
        <div class="wide">
          <dt>Paiements en ligne</dt>
          <dd>
            {#each detailsPayments as p}
              <div>
                {formatEUR(p.amount)} le {formatDate(p.date)}{#if p.outcome && PAYMENT_OUTCOME_NOTES[p.outcome]}<span class="payment-flag"> · {PAYMENT_OUTCOME_NOTES[p.outcome]}</span>{/if}
              </div>
            {/each}
          </dd>
        </div>
      {/if}
    </dl>

    {#if detailsSaleItems.length === 0}
      <EmptyState title="Aucun article" compact />
    {:else}
      <DataTable caption="Articles de la vente">
        <thead>
          <tr>
            <th scope="col">Article</th>
            <th scope="col" class="num">Qté</th>
            <th scope="col" class="num">Prix unit.</th>
            <th scope="col" class="num">Remise</th>
            <th scope="col" class="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {#each detailsSaleItems as item}
            <tr>
              <td>{saleItemDescription(item)}</td>
              <td class="num">{item.quantity}</td>
              <td class="num">{formatEUR(toNumber(item.price))}</td>
              <td class="num">
                {lineDiscountLabel(item)}
              </td>
              <td class="num"><strong>{formatEUR(lineTotal(item))}</strong></td>
            </tr>
          {/each}
        </tbody>
      </DataTable>
      <div class="detail-totals">
        {#if toNumber(detailsSale.global_discount) > 0}
          <p><span>Sous-total articles</span><span>{formatEUR(itemsSubtotal(detailsSaleItems))}</span></p>
          <p>
            <span>Ristourne globale {detailsSale.global_discount_type === "percent" ? `(${formatPercent(toNumber(detailsSale.global_discount))})` : "(montant)"}</span>
            <span>−{formatEUR(globalDiscountAmount(detailsSaleItems, detailsSale.total_price))}</span>
          </p>
        {/if}
        <p class="grand"><span>Total</span><span>{formatEUR(detailsSale.total_price)}</span></p>
      </div>
    {/if}
  {/if}
  {#snippet footer()}
      {#if detailsSale?.status === "closed"}
        <Button onclick={() => downloadInvoice(detailsSale.id)}><IconDownload size={16} strokeWidth={1.75} /> Télécharger la facture</Button>
      {/if}
      {#if detailsSale && isPayableOnline(detailsSale) && !detailsPayments.length}
        <Button
          onclick={() => {
            paymentLinkSale = detailsSale;
            closeDetailsModal();
          }}><IconEuro size={16} strokeWidth={1.75} /> Lien de paiement</Button
        >
      {/if}
      {#if isEditable("sale", detailsSale?.status)}
        <Button
          onclick={() => {
            const s = detailsSale;
            closeDetailsModal();
            openEditModal(s);
          }}><IconPencil size={16} strokeWidth={1.75} /> Modifier</Button
        >
      {/if}
      <Button variant="primary" onclick={closeDetailsModal}>Fermer</Button>
  {/snippet}
</Modal>

<PaymentLinkModal sale={paymentLinkSale} onclose={() => (paymentLinkSale = null)} />

<style>
  .payment-flag {
    color: var(--warn);
    font-weight: 600;
  }

  .ask-warnings {
    display: grid;
    margin-top: 16px;
  }

  .toolbar {
    display: flex;
    gap: 12px;
    margin-bottom: 16px;
  }

  .search {
    position: relative;
    flex: 0 1 380px;
    display: flex;
    align-items: center;
    color: var(--ink-2);
  }

  .search :global(svg) {
    position: absolute;
    left: 12px;
  }

  .search input {
    padding-left: 36px;
  }

  .period {
    flex: 0 0 220px;
  }

  .empty-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
  }

  .tasting-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: 8px;
    padding: 1px 8px;
    border-radius: var(--r-pill);
    background: var(--mist);
    color: var(--teal-700);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }

  .link-cell {
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    font-weight: 600;
    color: var(--ink);
    cursor: pointer;
    text-align: left;
  }

  .link-cell:hover {
    color: var(--teal-700);
    text-decoration: underline;
  }

  .label-short {
    display: none;
  }

  .mobile-only {
    display: none;
  }

  .cards {
    list-style: none;
    margin: 0;
    padding: 0;
    flex-direction: column;
    gap: 8px;
  }

  .sale-card {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-right: 4px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
  }

  .sale-card-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 8px 12px 14px;
    border: none;
    background: none;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .sc-top,
  .sc-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .sc-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ——— Formulaire ——— */
  .will-be {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 10px;
    border-radius: var(--r-pill);
    background: var(--st-pending-bg);
    color: var(--st-pending-fg);
    font-size: 12px;
    font-weight: 500;
  }

  .sale-form {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .chip {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--control-h);
    padding: 0 4px 0 6px;
    border: 1px solid var(--input-border);
    border-radius: var(--r-sm);
    background: var(--control-bg);
  }

  .chip-avatar {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--mist);
    color: var(--teal-700);
    font-size: 11px;
    font-weight: 600;
  }

  .chip-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hint {
    margin: 0;
  }

  .items-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .items-head h3 {
    margin: 0;
  }

  .req {
    color: var(--danger);
  }

  .items-box {
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--card);
    overflow: hidden;
  }

  .items-scroll {
    overflow-x: auto;
  }

  .items-table td {
    height: auto;
    padding-top: 10px;
    padding-bottom: 10px;
  }

  .product-cell {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .product-name {
    display: flex;
    flex-direction: column;
  }

  .stock-warn {
    margin: 4px 0 0;
  }

  .add-row {
    display: grid;
    grid-template-columns: minmax(200px, 2.2fr) 72px 104px minmax(140px, 1.3fr) auto;
    gap: 10px;
    align-items: end;
    padding: 12px;
    background: var(--table-head);
    border-top: 1px solid var(--border-soft);
  }

  .add-row > * {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .num-input {
    text-align: right;
  }

  .totals {
    display: flex;
    align-items: baseline;
    gap: 20px;
    margin-right: auto;
    font-size: 13px;
    color: var(--ink-2);
  }

  .totals strong {
    color: var(--ink);
  }

  .totals .grand strong {
    font-family: var(--font-serif);
    font-size: 26px;
    font-weight: 600;
    margin-left: 4px;
  }

  /* ——— Détail ——— */

  .detail-totals {
    margin-top: 12px;
  }

  .detail-totals p {
    display: flex;
    justify-content: space-between;
    margin: 4px 0;
    color: var(--ink-2);
  }

  .detail-totals .grand {
    color: var(--ink);
    font-weight: 600;
    font-size: 16px;
  }

  @media (max-width: 767px) {
    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: flex;
    }

    .label-long {
      display: none;
    }

    .label-short {
      display: inline;
    }

    .toolbar {
      flex-direction: column;
    }

    .search,
    .period {
      flex: 1 1 auto;
    }

    .add-row {
      grid-template-columns: 1fr 1fr;
    }

    .add-lot,
    .add-discount,
    .add-btn {
      grid-column: 1 / -1;
    }

    .totals {
      width: 100%;
      flex-wrap: wrap;
      gap: 8px 16px;
    }
  }
</style>
