import { browser } from "$app/environment";

/** localStorage du visiteur, sans erreur : valeur par défaut côté serveur, si absente ou illisible. */
export function readLocal<T>(key: string, fallback: T): T {
  if (!browser) return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Écrit dans le localStorage ; en cas de quota ou de navigation privée, l'état reste en mémoire. */
export function writeLocal(key: string, value: unknown) {
  if (!browser) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Tant pis : rien n'est gardé. */
  }
}
