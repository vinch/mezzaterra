import { fetchCatalogKinds } from "$lib/publicData";
import { shopState } from "$lib/server/shop";
import type { LayoutServerLoad } from "./$types";

/* Catalogues de la navigation publique (« Nos huiles » dès qu'il y en a) et état de la boutique en
   ligne, lus côté serveur : une seule fois, et non à nouveau à l'hydratation. L'accueil, hors de ce
   groupe, les lit dans son +page.ts et son +page.server.ts. */
export const load: LayoutServerLoad = async ({ cookies }) => {
  const [catalogKinds, shop] = await Promise.all([fetchCatalogKinds(), shopState(cookies)]);
  return { catalogKinds, shop };
};
