<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { errorMessage, latestOnly } from "#lib/async.ts";
  import { fetchAllRows, supabase } from "#lib/supabase.ts";
  import ManagePageShell from "#lib/components/manage/ManagePageShell.svelte";
  import Spinner from "#lib/ui/Spinner.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Card from "#lib/ui/Card.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import Field from "#lib/ui/Field.svelte";
  import Select from "#lib/ui/Select.svelte";
  import { formatDateLong, formatTime, todayIso } from "#lib/dates.ts";
  import { formatEUR } from "#lib/format.ts";
  import { isValidEmail } from "#lib/contact.ts";
  import { isPrivateTasting, tastingTitle } from "#lib/publicData.ts";
  import {
    NotSentError,
    campaignKey,
    planCampaign,
    readCampaignLog,
    sendCampaign,
    type CampaignMessage,
    type CampaignReport,
  } from "#lib/campaign.ts";
  import { FLYER_HEIGHT, FLYER_WIDTH, drawTastingFlyer, loadFlyerAssets, type FlyerOptions } from "#lib/tastingFlyer.ts";

  type Recipient = { email: string; source: string };

  let loading = $state(true);
  let error = $state("");
  let sendEnabled = $state(false);

  let subscribers = $state<{ email: string }[]>([]);
  /** Adresses désinscrites : exclues de toutes les audiences (le serveur le vérifie aussi à l'envoi). */
  let unsubscribed = $state.raw<Set<string>>(new Set());
  let customers = $state<{ email: string; first_name: string }[]>([]);
  let tastings = $state<any[]>([]);
  /** Emails de ceux qui viennent à la dégustation choisie ; null tant qu'ils ne sont pas lus. */
  let attendees = $state.raw<string[] | null>(null);

  let useSubscribers = $state(true);
  let useCustomers = $state(true);
  let useRegistrants = $state(false);
  let registrantTastingId = $state("");

  let template = $state<"invite" | "reminder" | "free">("invite");
  let tastingId = $state("");
  let subject = $state("");
  let message = $state("");
  let attachFlyer = $state(true);

  let sending = $state(false);
  let sendingTotal = $state(0);
  let confirmOpen = $state(false);
  let report = $state.raw<CampaignReport | null>(null);
  let copied = $state("");

  async function fetchUnsubscribed(): Promise<Set<string>> {
    const rows = await fetchAllRows<{ email: string }>((a, b) =>
      supabase.from("email_recipient").select("email").not("unsubscribed_at", "is", null).order("email").range(a, b),
    );
    return new Set(rows.map((r) => r.email));
  }

  onMount(async () => {
    try {
      const [subs, unsub, cust, tast, status] = await Promise.all([
        /* Paginé : au-delà de 1000 abonnés, PostgREST tronquerait la liste sans le dire. */
        fetchAllRows<{ email: string }>((a, b) =>
          supabase.from("email_subscriber").select("email").order("created_at", { ascending: false }).order("id").range(a, b),
        ),
        fetchUnsubscribed(),
        fetchAllRows<{ email: string | null; first_name: string | null }>((a, b) =>
          supabase.from("customer").select("email, first_name").not("email", "is", null).order("id").range(a, b),
        ),
        supabase.from("tasting").select("*").order("date", { ascending: false }),
        fetch("/api/campaign")
          .then((r) => (r.ok ? r.json() : { enabled: false }))
          .catch(() => ({ enabled: false })),
      ]);
      subscribers = subs;
      unsubscribed = unsub;
      customers = cust.filter((c) => c.email) as any[];
      tastings = tast.data || [];
      sendEnabled = Boolean(status?.enabled);

      const upcoming = tastings.filter((t) => t.date >= todayIso() && !isPrivateTasting(t)).sort((a, b) => a.date.localeCompare(b.date));
      tastingId = upcoming[0]?.id || tastings[0]?.id || "";
      registrantTastingId = tastingId;
      applyTemplate();
    } catch (e) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
  });

  /* Dégustation changée pendant un chargement : seule la réponse de la dernière compte. */
  const latestAttendees = latestOnly((e) => (error = `Participants illisibles : ${errorMessage(e)}`));

  /** Ceux qui viennent : inscrits confirmés (pas la liste d'attente) et participants ajoutés à la main. */
  async function loadAttendees(id: string) {
    attendees = null;
    error = "";
    const emails = await latestAttendees.run(async () => {
      const [registrations, participants] = await Promise.all([
        supabase.from("tasting_registration").select("email, customer_id").eq("tasting_id", id).eq("status", "confirmed"),
        supabase.from("tasting_customer").select("customer_id, customer ( email )").eq("tasting_id", id),
      ]);
      const failed = registrations.error ?? participants.error;
      if (failed) throw new Error(failed.message);
      /* Un inscrit est aussi participant : une seule adresse pour lui, celle de sa réservation. */
      const booked = new Set((registrations.data ?? []).map((r) => r.customer_id));
      return [
        ...(registrations.data ?? []).map((r) => r.email),
        ...(participants.data ?? []).filter((p) => !booked.has(p.customer_id)).map((p) => p.customer?.email ?? ""),
      ];
    });
    if (emails) attendees = emails;
  }

  function tastingUrl(t: any, hash = ""): string {
    return `${window.location.origin}/degustations/${t.id}${hash}`;
  }

  function applyTemplate() {
    /* Lecture directe : appelé dans onMount, avant que les déclarations réactives ne se mettent à jour. */
    const t = tastings.find((x) => x.id === tastingId) ?? null;
    const when = t ? `${formatDateLong(t.date)}${t.start_time ? ` à ${formatTime(t.start_time)}` : ""}` : "";
    if (template === "invite" && t) {
      subject = `Invitation — ${tastingTitle(t)}, ${formatDateLong(t.date).toLowerCase()}`;
      message = [
        "Bonjour,",
        `Nous serions ravis de vous accueillir pour notre prochaine dégustation : ${when}${t.location ? `, à ${t.location}` : ""}.`,
        [t.description, t.price ? `Participation : ${formatEUR(t.price)} par personne.` : ""].filter(Boolean).join("\n"),
        `Les places sont limitées — réservez la vôtre ici :\n${tastingUrl(t, "#reserver")}`,
        "À très vite,\nL’équipe Mezzaterra",
      ]
        .filter(Boolean)
        .join("\n\n");
      useRegistrants = false;
    } else if (template === "reminder" && t) {
      subject = `C’est bientôt : ${tastingTitle(t)}`;
      message = [
        "Bonjour,",
        `Petit rappel : nous vous attendons ${when}${t.location ? `, à ${t.location}` : ""}.`,
        `Le soir même, scannez le QR code sur la table pour suivre la dégustation, noter ce que vous goûtez et mettre vos coups de cœur de côté :\n${tastingUrl(t, "/live")}`,
        "À demain,\nL’équipe Mezzaterra",
      ].join("\n\n");
      useSubscribers = false;
      useCustomers = false;
      useRegistrants = true;
      registrantTastingId = t.id;
      attachFlyer = false;
    } else if (template === "free") {
      subject = "";
      message = "Bonjour,\n\n\n\nÀ bientôt,\nL’équipe Mezzaterra";
    }
  }

  async function flyerBase64(): Promise<string | null> {
    if (!flyerOptions) return null;
    const options = flyerOptions;
    const assets = await loadFlyerAssets();
    const canvas = document.createElement("canvas");
    canvas.width = FLYER_WIDTH;
    canvas.height = FLYER_HEIGHT;
    drawTastingFlyer(canvas.getContext("2d")!, assets, options);
    return canvas.toDataURL("image/png").split(",")[1] ?? null;
  }

  /** Appelée après confirmation via le ConfirmDialog. */
  async function send() {
    if (!canSend) return;
    const audience = recipients.map((r) => r.email);
    const current = campaign;
    sending = true;
    sendingTotal = plan.toSend.length;
    report = null;
    error = "";
    try {
      /* Un seul envoi à la fois : deux onglets se partageraient mal le carnet des adresses servies. */
      await navigator.locks.request("mz-campaign", { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error("Un envoi est déjà en cours dans un autre onglet.");
        const content = current.flyer ? await flyerBase64() : null;
        if (current.flyer && !content) throw new Error("Visuel de la soirée impossible à générer.");
        const attachment = content ? { filename: "degustation-mezzaterra.png", content } : null;
        await sendCampaign(
          readCampaignLog(campaignKey(current)),
          audience,
          (to) => postCampaign({ ...current, to, attachment }),
          (r) => {
            report = structuredClone(r);
            unsubscribed = new Set([...unsubscribed, ...r.unsubscribed]);
          },
        );
      });
    } catch (e) {
      error = `Envoi interrompu : ${errorMessage(e)}`;
    } finally {
      sending = false;
    }
  }

  async function postCampaign(body: CampaignMessage & { to: string[]; attachment: unknown }) {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const res = await fetch("/api/campaign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session?.access_token ?? ""}`,
      },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res) throw new Error("connexion perdue, les derniers emails sont peut-être partis.");
    if (res.ok) return res.json();
    const out = await res.json().catch(() => null);
    const message = out?.message || `erreur ${res.status}`;
    /* 4xx : refusé par le serveur avant tout envoi. Au-delà, on ne sait pas. */
    throw res.status < 500 ? new NotSentError(message) : new Error(message);
  }

  /** Relit les désinscrits au moment du clic : hors envoi direct, rien d'autre ne les écarte. */
  async function freshAddresses(): Promise<string[]> {
    unsubscribed = await fetchUnsubscribed();
    return recipients.map((r) => r.email);
  }

  async function copyAddresses() {
    error = "";
    try {
      /* Promesse donnée au presse-papiers : Safari refuse une copie faite après une attente. */
      const text = freshAddresses().then((emails) => new Blob([emails.join(", ")], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
      showCopied("emails");
    } catch (e) {
      error = `Adresses non copiées : ${errorMessage(e)}`;
    }
  }

  async function openMailbox() {
    error = "";
    try {
      await freshAddresses();
      window.location.href = mailtoHref;
    } catch (e) {
      error = `Désinscrits illisibles, messagerie non ouverte : ${errorMessage(e)}`;
    }
  }

  async function copy(text: string, what: string) {
    await navigator.clipboard.writeText(text);
    showCopied(what);
  }

  function showCopied(what: string) {
    copied = what;
    setTimeout(() => (copied = ""), 1800);
  }

  $effect.pre(() => {
    if (useRegistrants && registrantTastingId) untrack(() => void loadAttendees(registrantTastingId));
  });
  /** Destinataires dédoublonnés, désinscrits exclus ; `excluded` compte ceux qu'on a retirés. */
  let audience = $derived.by(() => {
    const map = new Map<string, Recipient>();
    const excluded = new Set<string>();
    const add = (email: string | null | undefined, source: string) => {
      const e = (email || "").trim().toLowerCase();
      if (!isValidEmail(e)) return;
      if (unsubscribed.has(e)) excluded.add(e);
      else if (!map.has(e)) map.set(e, { email: e, source });
    };
    if (useSubscribers) for (const s of subscribers) add(s.email, "Newsletter");
    if (useCustomers) for (const c of customers) add(c.email, "Client");
    if (useRegistrants) for (const e of attendees ?? []) add(e, "Participant");
    return { recipients: [...map.values()], excluded: excluded.size };
  });
  let recipients = $derived(audience.recipients);
  const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
  let recipientsLabel = $derived(plural(recipients.length, "destinataire", "destinataires"));
  /** Ce que montre le visuel joint ; null sans visuel. */
  let flyerOptions = $derived.by<FlyerOptions | null>(() => {
    const t = attachFlyer && template !== "free" ? tastings.find((x) => x.id === tastingId) : null;
    /* Heure ou prix inconnus : le visuel n'en montre pas. */
    return t ? { date: t.date, time: t.start_time, price: t.price == null ? null : Number(t.price) } : null;
  });
  let campaign = $derived<CampaignMessage>({
    subject,
    text: message,
    flyer: flyerOptions ? JSON.stringify(flyerOptions) : "",
  });
  let plan = $derived.by(() => {
    /* Un envoi commence ou finit : le carnet est à relire. */
    void sending;
    return planCampaign(readCampaignLog(campaignKey(campaign)), recipients.map((r) => r.email));
  });
  let toSendLabel = $derived(plural(plan.toSend.length, "destinataire", "destinataires"));
  let audienceReady = $derived(!useRegistrants || !!attendees);
  let canSend = $derived(!!subject.trim() && !!message.trim() && plan.toSend.length > 0 && audienceReady);

  let problems = $derived(!!report && report.failures.length + report.uncertain.length > 0);
  function reportText(r: CampaignReport): string {
    const parts = [plural(r.sent, "email envoyé", "emails envoyés")];
    if (r.unsubscribed.length) parts.push(plural(r.unsubscribed.length, "désinscrit exclu", "désinscrits exclus"));
    return `${parts.join(" — ")}.`;
  }
  /** « a@…, b@… et 98 autres » */
  function addressList(emails: string[]): string {
    return emails.length > 4 ? `${emails.slice(0, 3).join(", ")} et ${emails.length - 3} autres` : emails.join(", ");
  }
  let mailtoHref = $derived(`mailto:?bcc=${encodeURIComponent(recipients.map((r) => r.email).join(","))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`);
  /* Les clients mail tronquent les URLs trop longues : au-delà, on propose seulement la copie. */
  let mailtoUsable = $derived(mailtoHref.length < 8000);
</script>

<svelte:head>
  <title>Campagnes - Gestion</title>
</svelte:head>

<ManagePageShell title="Campagnes email">
  {#if loading}
    <Spinner />
  {:else}
    {#if error}<div class="error-message" role="alert">{error}</div>{/if}
    {#if report}
      {#if report.sent || !(error || problems)}<div class="success-message" role="status">{reportText(report)}</div>{/if}
      {#if problems}
        <div class="warning-message" role="alert">
          <ul class="failures">
            {#each report.failures as f}
              <li><strong>Pas envoyé</strong> à {addressList(f.emails)} ({f.reason}).</li>
            {/each}
            {#each report.uncertain as f}
              <li><strong>Peut-être envoyé</strong> à {addressList(f.emails)} ({f.reason}).</li>
            {/each}
            {#if report.stopped}<li>Envoi arrêté là. Les destinataires suivants n’ont rien reçu : relancez plus tard.</li>{/if}
          </ul>
        </div>
      {/if}
    {/if}

    <div class="layout">
      <Card title="1. Message">
        <div class="stack">
          <div class="templates" role="radiogroup" aria-label="Modèle">
            <label class="ui-chip"><input type="radio" bind:group={template} value="invite" onchange={applyTemplate} /> Invitation</label>
            <label class="ui-chip"><input type="radio" bind:group={template} value="reminder" onchange={applyTemplate} /> Rappel aux participants</label>
            <label class="ui-chip"><input type="radio" bind:group={template} value="free" onchange={applyTemplate} /> Message libre</label>
          </div>

          {#if template !== "free"}
            <Field id="camp-tasting" label="Dégustation">
              <Select id="camp-tasting" bind:value={tastingId} onchange={applyTemplate}>
                {#each tastings as t}
                  <option value={t.id}>{tastingTitle(t)} — {formatDateLong(t.date)}</option>
                {/each}
              </Select>
            </Field>
          {/if}

          <Field id="camp-subject" label="Objet">
            <input id="camp-subject" class="ui-control" bind:value={subject} />
          </Field>
          <Field id="camp-message" label="Message" help="Texte simple : les liens deviennent cliquables. L’envoi direct ajoute un lien de désinscription à chaque email.">
            {#snippet children({ describedby })}
              <textarea id="camp-message" class="ui-control" rows="14" bind:value={message} aria-describedby={describedby}></textarea>
            {/snippet}
          </Field>
          {#if template !== "free"}
            <label class="checkbox-label"><input type="checkbox" bind:checked={attachFlyer} /> Joindre le visuel de la soirée (généré automatiquement)</label>
          {/if}
        </div>
      </Card>

      <Card title="2. Destinataires" subtitle={recipientsLabel}>
        <div class="stack">
          <label class="checkbox-label"><input type="checkbox" bind:checked={useSubscribers} /> Abonnés newsletter <span class="t-muted">({subscribers.length})</span></label>
          <label class="checkbox-label"><input type="checkbox" bind:checked={useCustomers} /> Clients avec email <span class="t-muted">({customers.length})</span></label>
          <label class="checkbox-label"><input type="checkbox" bind:checked={useRegistrants} /> Participants à une dégustation</label>
          {#if useRegistrants}
            <div class="indent">
              <Select bind:value={registrantTastingId} ariaLabel="Dégustation des participants">
                {#each tastings as t}
                  <option value={t.id}>{tastingTitle(t)} — {formatDateLong(t.date)}</option>
                {/each}
              </Select>
              <p class="t-caption flush">Inscrits confirmés et participants ajoutés à la main, sans la liste d’attente.</p>
            </div>
          {/if}
          <p class="t-caption flush">
            Doublons fusionnés automatiquement.{#if audience.excluded}
              {audience.excluded} désinscrit{audience.excluded > 1 ? "s" : ""} exclu{audience.excluded > 1 ? "s" : ""}.{/if}
          </p>

          <details>
            <summary>Voir la liste</summary>
            <ul class="emails">
              {#each recipients as r}
                <li>{r.email} <span class="t-muted">· {r.source}</span></li>
              {/each}
            </ul>
          </details>

          <h3 class="t-card-title send-title">3. Envoi</h3>
          {#if sendEnabled}
            <Button variant="primary" size="lg" block disabled={sending || !canSend} onclick={() => (confirmOpen = true)}>
              {sending ? "Envoi en cours…" : `Envoyer à ${toSendLabel}`}
            </Button>
            {#if plan.served}
              <p class="t-caption flush">
                {plural(plan.served, "destinataire a déjà reçu", "destinataires ont déjà reçu")} exactement ce message : pas de second envoi.
              </p>
            {/if}
            {#if plan.uncertain}
              <p class="t-caption flush">
                {plural(plan.uncertain, "destinataire l’a peut-être déjà reçu", "destinataires l’ont peut-être déjà reçu")} : relancer ne crée pas de doublon.
              </p>
            {/if}
            {#if plan.stuck.length}
              <p class="t-caption flush">
                Peut-être déjà reçu, trop ancien pour relancer sans risque de doublon, à vérifier chez Resend : {plan.stuck.join(", ")}.
              </p>
            {/if}
          {:else}
            <p class="warning-message">
              L’envoi direct n’est pas configuré. Ajoutez <code>RESEND_API_KEY</code> et <code>CAMPAIGN_FROM</code>
              aux variables d’environnement du serveur pour envoyer depuis ici. En attendant :
            </p>
          {/if}
          <div class="fallback">
            <Button onclick={copyAddresses} disabled={!recipients.length || !audienceReady}>
              {copied === "emails" ? "Copié ✓" : "Copier les adresses"}
            </Button>
            <Button onclick={() => copy(message, "message")}>
              {copied === "message" ? "Copié ✓" : "Copier le message"}
            </Button>
            {#if mailtoUsable && recipients.length}
              <Button onclick={openMailbox} disabled={!audienceReady}>Ouvrir ma messagerie (Cci)</Button>
            {/if}
          </div>
        </div>
      </Card>
    </div>
  {/if}
</ManagePageShell>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Envoyer cette campagne ?"
  message={sending
    ? `Envoi en cours : ${report?.sent ?? 0} sur ${sendingTotal}. Gardez cette page ouverte.`
    : `« ${subject} » sera envoyé à ${toSendLabel}.`}
  confirmLabel="Oui, envoyer"
  tone="primary"
  action={send}
/>

<style>
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(300px, 1fr);
    gap: 24px;
    align-items: start;
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .send-title {
    margin: 16px 0 0;
  }

  .templates {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .indent {
    display: grid;
    gap: 6px;
    margin-left: 26px;
  }

  .flush {
    margin: 0;
  }

  details summary {
    cursor: pointer;
    color: var(--teal-600);
  }

  .emails {
    max-height: 14rem;
    overflow-y: auto;
    margin: 8px 0 0;
    padding-left: 18px;
    font-size: 13px;
  }

  .failures {
    margin: 0;
    padding-left: 18px;
    overflow-wrap: anywhere;
  }

  .fallback {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  @media (max-width: 1000px) {
    .layout {
      grid-template-columns: 1fr;
    }
  }
</style>
