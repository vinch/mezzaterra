import { browser } from "$app/env";

/** `localStorage` : gardé et partagé entre les onglets ; `sessionStorage` : cet onglet seulement. */
type Area = "localStorage" | "sessionStorage";

/** localStorage du visiteur, sans erreur : valeur par défaut côté serveur, si absente ou illisible. */
export function readLocal<T>(key: string, fallback: T, area: Area = "localStorage"): T {
  if (!browser) return fallback;
  try {
    const raw = window[area].getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Écrit dans le localStorage ; en cas de quota ou de navigation privée, l'état reste en mémoire (renvoie
 * alors false).
 */
export function writeLocal(key: string, value: unknown, area: Area = "localStorage"): boolean {
  if (!browser) return false;
  try {
    window[area].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    /* Tant pis : rien n'est gardé. */
    return false;
  }
}
