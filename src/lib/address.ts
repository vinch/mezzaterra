/**
 * Autocomplétion d'adresses avec Photon (komoot), sur les données OpenStreetMap : gratuit, sans clé,
 * en usage raisonnable. Nominatim, l'autre service OSM gratuit, interdit l'autocomplétion.
 */

export type AddressSuggestion = {
  /** « Rue des Stations 12 » (adresse ligne 1). */
  line1: string;
  zip: string;
  city: string;
  /** Code ISO du pays, en majuscules (« BE »). */
  countryCode: string;
  /** « 7191 Écaussinnes-Lalaing », suivi du pays hors Belgique (« 65023 Salle · IT »). */
  place: string;
  /** Adresse complète sur une ligne : « Rue des Stations 12, 7191 Écaussinnes-Lalaing ». */
  label: string;
};

/** Résultats proches d'Écaussinnes d'abord. */
const BIAS = { lat: "50.56", lon: "4.17" };

const HOME_COUNTRY = "BE";

type PhotonProps = {
  name?: string;
  street?: string;
  housenumber?: string;
  postcode?: string;
  city?: string;
  district?: string;
  countrycode?: string;
};

function toSuggestion(p: PhotonProps): AddressSuggestion {
  const line1 = [p.street ?? p.name, p.housenumber].filter(Boolean).join(" ");
  const zip = p.postcode ?? "";
  const city = p.city ?? p.district ?? "";
  const countryCode = (p.countrycode ?? "").toUpperCase();
  const zipCity = [zip, city].filter(Boolean).join(" ");
  const place = countryCode && countryCode !== HOME_COUNTRY ? `${zipCity} · ${countryCode}` : zipCity;
  return { line1, zip, city, countryCode, place, label: [line1, zipCity].filter(Boolean).join(", ") };
}

/** Rues et adresses correspondant à la saisie (3 caractères au moins), sans doublons ; vide si le service répond en erreur. */
export async function searchAddresses(query: string, signal?: AbortSignal): Promise<AddressSuggestion[]> {
  if (query.trim().length < 3) return [];
  const params = new URLSearchParams({ q: query, lang: "fr", limit: "6", ...BIAS });
  params.append("layer", "house");
  params.append("layer", "street");
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
  if (!res.ok) return [];
  const { features = [] } = (await res.json()) as { features?: { properties: PhotonProps }[] };
  const byLabel = new Map<string, AddressSuggestion>();
  for (const f of features) {
    const s = toSuggestion(f.properties);
    if (s.line1 && !byLabel.has(s.label)) byLabel.set(s.label, s);
  }
  return [...byLabel.values()];
}
