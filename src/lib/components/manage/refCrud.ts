import type { AddressSuggestion } from "#lib/address.ts";
import type { Country, Region } from "#lib/types.ts";
import { DEFAULT_KIND, PRODUCT_KIND_OPTIONS } from "#lib/productKinds.ts";
import type { SortValue } from "#lib/sort.ts";

/** Description des pages de référentiel (RefCrudPage) : champs, colonnes et listes de choix. */

export type RefOption = { value: string; label: string };

/**
 * Champ du formulaire. Les valeurs vides des champs facultatifs sont enregistrées à `null` ; une case à
 * cocher (`checkbox`, colonne booléenne non nulle) à `true` ou `false`.
 */
export type RefField = {
  key: string;
  label: string;
  /** `address` : champ texte avec suggestions d'adresses (AddressInput), voir `fill`. */
  type?: "text" | "textarea" | "email" | "tel" | "url" | "number" | "select" | "checkbox" | "address";
  required?: boolean;
  /** Options d'un `select` (souvent issues d'un autre référentiel, donc réactives). */
  options?: RefOption[];
  /** Occupe toute la largeur (sinon deux champs par ligne). */
  full?: boolean;
  placeholder?: string;
  help?: string;
  /** Valeur proposée à la création. */
  default?: string;
  maxlength?: number;
  /** Nettoie une saisie non vide avant l'enregistrement ; `null` la refuse, avec `invalid` comme message. */
  normalize?: (value: string) => string | null;
  invalid?: string;
  /** Champ `address` : autres champs remplacés par ceux de la suggestion choisie (vidés s'il ne les a pas). */
  fill?: (address: AddressSuggestion) => Record<string, string>;
};

/** Colonne du tableau (la première est en gras, ou lien vers la fiche). */
export type RefColumn = {
  label: string;
  value: (row: any) => string | null | undefined;
  /** Lien externe ouvert dans un nouvel onglet. */
  href?: (row: any) => string | null | undefined;
  /** Coupe le texte au-delà de N caractères (texte complet en infobulle). */
  truncate?: number;
  /**
   * Tri dans l'en-tête : par défaut sur le texte affiché, sauf lien ou texte coupé (non triables) ;
   * une fonction trie sur une autre valeur, `false` exclut la colonne.
   */
  sort?: false | ((row: any) => SortValue);
};

/** Colonne « Pays » (« 🇮🇹 Italie »), triée sur le nom et non sur le drapeau. */
export const COUNTRY_COLUMN: RefColumn = {
  label: "Pays",
  value: (r) => countryLabel(r.country),
  sort: (r) => r.country?.name,
};

/** « 🇮🇹 Italie » (vide sans pays). */
export function countryLabel(c: { flag?: string | null; name?: string | null } | null | undefined): string {
  return [c?.flag, c?.name].filter(Boolean).join(" ");
}

export function countryOptions(countries: Country[]): RefOption[] {
  return countries.map((c) => ({ value: c.id, label: countryLabel(c) }));
}

/** Type de produit d'un référentiel propre à un produit (appellations, cépages et variétés) : ajouté par `kindTabs`. */
export const KIND_FIELD: RefField = {
  key: "kind",
  label: "Produit",
  type: "select",
  options: PRODUCT_KIND_OPTIONS,
  required: true,
  default: DEFAULT_KIND,
  help: "Ne change plus une fois utilisé.",
};

/** « Abruzzo · Italie ». */
export function regionOptions(regions: Region[]): RefOption[] {
  return regions.map((r) => ({ value: r.id, label: [r.name, r.country?.name].filter(Boolean).join(" · ") }));
}

/** Coordonnées : email, téléphone, adresse et pays (clients, fournisseurs, transporteurs). */
export function addressFields(countries: Country[]): RefField[] {
  return [
    { key: "email", label: "Email", type: "email" },
    { key: "phone_number", label: "Téléphone", type: "tel" },
    {
      key: "address_line_1",
      label: "Adresse ligne 1",
      type: "address",
      full: true,
      fill: (a) => ({
        zip_code: a.zip,
        city: a.city,
        country_id: countries.find((c) => c.iso_code.toUpperCase() === a.countryCode)?.id ?? "",
      }),
    },
    { key: "address_line_2", label: "Adresse ligne 2", full: true },
    { key: "zip_code", label: "Code postal" },
    { key: "city", label: "Ville" },
    { key: "country_id", label: "Pays", type: "select", options: countryOptions(countries) },
  ];
}

/** Contact professionnel (fournisseurs, transporteurs). */
export function contactFields(countries: Country[]): RefField[] {
  return [
    { key: "name", label: "Nom", required: true, full: true },
    ...addressFields(countries),
    { key: "vat", label: "Numéro de TVA" },
  ];
}

export const CONTACT_COLUMNS: RefColumn[] = [
  { label: "Nom", value: (s) => s.name },
  { label: "Email", value: (s) => s.email, sort: false },
  { label: "Téléphone", value: (s) => s.phone_number, sort: false },
  { label: "Ville", value: (s) => s.city },
  COUNTRY_COLUMN,
  { label: "TVA", value: (s) => s.vat, sort: false },
];
