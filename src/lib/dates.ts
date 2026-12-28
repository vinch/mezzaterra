/**
 * Dates « calendrier » (colonnes `date` Postgres, sans fuseau) : on les parse en local
 * pour éviter qu'un `new Date("2026-10-16")` (UTC) ne recule d'un jour selon le fuseau.
 * « Aujourd'hui » et l'heure de la soirée sont ceux de Bruxelles, sur le serveur (en UTC) comme dans le
 * navigateur : sans cela, la page calculée par le serveur aurait une ou deux heures de retard.
 */

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** « 2026-10-16 » à partir d'une date ou d'un horodatage ISO (champs `<input type="date">`) ; "" si vide. */
export function isoDateOnly(value: string | null | undefined): string {
  return value ? value.split("T")[0] : "";
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** « 2026-10-16 » d'une date « calendrier » construite en local (`parseIsoDate`) ; pour un instant : `brusselsClock`. */
function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const brusselsParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Brussels",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/** Jour (« 2026-10-16 ») et heure (0 à 23) à Bruxelles à l'instant `d`. */
function brusselsClock(d: Date): { date: string; hour: number } {
  const p = Object.fromEntries(brusselsParts.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** « 2026-10-16 » : jour d'un horodatage (`timestamptz`) à Bruxelles, pas le jour UTC de la chaîne. */
export function localIsoDate(timestamp: string): string {
  return brusselsClock(new Date(timestamp)).date;
}

export function todayIso(now = new Date()): string {
  return brusselsClock(now).date;
}

export function addDaysIso(iso: string, days: number): string {
  const d = parseIsoDate(iso);
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
}

const longDate = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const shortMonth = new Intl.DateTimeFormat("fr-FR", { month: "short" });

/** « oct » : mois abrégé, sans point. */
export function formatShortMonth(d: Date): string {
  return shortMonth.format(d).replace(".", "");
}

export function formatDateLong(iso: string): string {
  const s = longDate.format(parseIsoDate(iso));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatDayMonth(iso: string): { day: string; month: string; year: string } {
  const d = parseIsoDate(iso);
  return {
    day: String(d.getDate()),
    month: formatShortMonth(d),
    year: String(d.getFullYear()),
  };
}

/** « 19h30 » à partir de « 19:30:00 ». */
export function formatTime(time: string | null | undefined): string {
  if (!time) return "";
  const [h, m] = time.split(":");
  return m && m !== "00" ? `${Number(h)}h${m}` : `${Number(h)}h`;
}

/** Nombre de jours entre aujourd'hui et `iso` (négatif si passé). */
export function daysUntil(iso: string, now = new Date()): number {
  const today = parseIsoDate(todayIso(now)).getTime();
  return Math.round((parseIsoDate(iso).getTime() - today) / 86_400_000);
}

/** « Aujourd’hui », « Demain », « Dans 5 jours » pour un écart `daysUntil` positif ou nul. */
export function daysAwayLabel(delta: number): string {
  return delta === 0 ? "Aujourd’hui" : delta === 1 ? "Demain" : `Dans ${delta} jours`;
}

function icsEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function icsLocal(date: string, time: string): string {
  const [h = "19", m = "00"] = time.split(":");
  return `${date.replace(/-/g, "")}T${h.padStart(2, "0")}${m.padStart(2, "0")}00`;
}

/** Fichier .ics (heure locale « flottante », durée par défaut 3 h). */
export function buildIcs(opts: {
  uid: string;
  title: string;
  date: string;
  time?: string | null;
  location?: string | null;
  description?: string | null;
  url?: string;
  durationHours?: number;
}): string {
  const time = opts.time || "19:00";
  const start = parseIsoDate(opts.date);
  const [h, m] = time.split(":").map(Number);
  start.setHours(h || 19, m || 0, 0, 0);
  const end = new Date(start.getTime() + (opts.durationHours ?? 3) * 3_600_000);
  const endTime = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Mezzaterra//Degustations//FR",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${opts.uid}@mezzaterra`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${icsLocal(opts.date, time)}`,
    `DTEND:${icsLocal(toIsoDate(end), endTime)}`,
    `SUMMARY:${icsEscape(opts.title)}`,
  ];
  if (opts.location) lines.push(`LOCATION:${icsEscape(opts.location)}`);
  const desc = [opts.description, opts.url].filter(Boolean).join("\n\n");
  if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
  if (opts.url) lines.push(`URL:${opts.url}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.join("\r\n");
}

/** Heure (de Bruxelles) jusqu'à laquelle une soirée de la veille est encore considérée « en direct ». */
export const LIVE_GRACE_HOUR = 6;

/** Dégustation en cours : le jour même, ou la nuit suivante jusqu'à 6 h. */
export function isLiveNow(iso: string, now = new Date()): boolean {
  const d = daysUntil(iso, now);
  return d === 0 || (d === -1 && brusselsClock(now).hour < LIVE_GRACE_HOUR);
}

/** Les produits d'une dégustation ne sont dévoilés sur le site qu'une fois la soirée terminée (après 6 h le lendemain). */
export function productsRevealed(iso: string, now = new Date()): boolean {
  return daysUntil(iso, now) < 0 && !isLiveNow(iso, now);
}
