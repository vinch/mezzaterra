import { fetchCatalogKinds } from "#lib/publicData.ts";
import { supabase } from "#lib/supabase.ts";
import { shopState } from "#lib/server/shop.ts";
import type { PageServerLoad } from "./$types";

type ProducerPin = { id: string; name: string; latitude: number | null; longitude: number | null };

async function fetchProducers(): Promise<ProducerPin[]> {
  try {
    const { data } = await supabase
      .from("producer")
      .select("id, name, latitude, longitude")
      .eq("hidden", false)
      .order("name");
    return (data || []) as ProducerPin[];
  } catch {
    return [];
  }
}

/* Producteurs, catalogues de la navigation et état de la boutique (cookie d'aperçu compris), en
   parallèle ; le reste du site les lit dans (site)/+layout.server.ts. */
export const load: PageServerLoad = async ({ cookies }) => {
  const [producers, catalogKinds, shop] = await Promise.all([fetchProducers(), fetchCatalogKinds(), shopState(cookies)]);
  return { producers, catalogKinds, shop };
};
