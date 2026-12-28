import { fold } from "#lib/format.ts";

/**
 * Recherche tolérante pour les noms dictés à la voix, que la transcription écrit comme ils sonnent
 * (« Chirasolo » pour « Cerasuolo », « Gelfi » pour « Guelfi ») : un mot de la recherche ressemble à
 * un mot du libellé s'il en est le début, s'il n'en diffère que d'une ou deux lettres, ou s'il a les
 * mêmes consonnes.
 */

function words(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Distance d'édition (insertion, suppression, substitution), arrêtée dès qu'elle dépasse `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Squelette sonore : consonnes sans « h » ni doublons (« cerasuolo » et « chirasolo » → « crsl »). */
function consonants(word: string): string {
  return word.replace(/[aeiouyh]/g, "").replace(/(.)\1+/g, "$1");
}

function isNumber(word: string): boolean {
  return /^\d+$/.test(word);
}

/** Mot de la recherche, avec son squelette sonore calculé une fois. */
type Term = { word: string; skeleton: string; number: boolean };

/** 2 = mot identique ou début de mot, 1 = proche (faute de dictée), 0 = sans rapport. */
function wordScore({ word: query, skeleton, number }: Term, word: string): number {
  if (word === query || (query.length >= 3 && word.startsWith(query))) return 2;
  if (number) {
    /* Un nombre (année, contenant) est exact : 2023 n'est pas 2022 ; « 22 » dicté vaut 2022. */
    return query.length === 2 && word.length === 4 && isNumber(word) && word.endsWith(query) ? 2 : 0;
  }
  const tolerance = query.length >= 8 ? 2 : query.length >= 4 ? 1 : 0;
  if (tolerance && editDistance(query, word, tolerance) <= tolerance) return 1;
  return skeleton.length >= 3 && skeleton === consonants(word) ? 1 : 0;
}

/**
 * Années de la recherche (« 2023 », ou « 23 ») absentes de tous les résultats : fuzzySearch rend alors
 * les autres années du même vin, ce qu'il faut dire.
 */
export function missingYears<T>(found: T[], query: string, text: (item: T) => string): string[] {
  const foundWords = found.flatMap((item) => words(text(item)));
  return words(query)
    .filter((w) => /^((19|20)\d\d|[1-3]\d)$/.test(w))
    .filter((word) => !foundWords.some((w) => wordScore({ word, skeleton: "", number: true }, w)));
}

/**
 * Éléments qui ressemblent à la recherche, les plus proches d'abord.
 * - Les noms comptent avant les nombres : « chirasolo 2022 » sans Cerasuolo 2022 renvoie les autres
 *   Cerasuolo, pas tous les lots de 2022. Parmi eux, ceux qui ont aussi le nombre passent seuls.
 * - Un mot absent du libellé (« rouge » pour un vin dont le type n'y figure pas) n'écarte pas tout :
 *   on garde les éléments qui reconnaissent le plus de mots.
 * - Les mots de moins de trois lettres (« de », « le ») sont ignorés, sauf les nombres (« 22 ») et
 *   sauf s'ils sont seuls (un nom court comme « Li »).
 */
export function fuzzySearch<T>(items: T[], query: string, text: (item: T) => string): T[] {
  const all = words(query);
  const kept = all.filter((w) => w.length >= 3 || isNumber(w));
  const terms: Term[] = (kept.length ? kept : all).map((word) => ({ word, skeleton: consonants(word), number: isNumber(word) }));
  if (!terms.length) return [];
  const scored = items.map((item) => {
    const itemWords = words(text(item));
    let names = 0;
    let numbers = 0;
    let score = 0;
    for (const term of terms) {
      const best = Math.max(0, ...itemWords.map((w) => wordScore(term, w)));
      if (best) term.number ? numbers++ : names++;
      score += best;
    }
    return { item, names, numbers, score };
  });
  const mostNames = Math.max(0, ...scored.map((s) => s.names));
  const byName = scored.filter((s) => s.names === mostNames);
  const mostNumbers = Math.max(0, ...byName.map((s) => s.numbers));
  if (!mostNames && !mostNumbers) return [];
  return byName
    .filter((s) => s.numbers === mostNumbers)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.item);
}
