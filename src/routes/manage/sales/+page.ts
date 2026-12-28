import { fetchAllRows, supabase } from "#lib/supabase.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async () => {
  /* Toutes les ventes, par pages de 1000 (la limite d'une lecture) ; l'id départage un même jour d'une page à l'autre. */
  const sales = await fetchAllRows<any>((from, to) =>
    supabase.from("sale").select("*, customer (*)").order("date", { ascending: false }).order("id").range(from, to),
  );

  return { sales };
};
