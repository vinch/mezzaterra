import { supabase } from "#lib/supabase.ts";
import { kindBySlug, PRODUCT_KINDS } from "#lib/productKinds.ts";
import { LOT_PUBLIC_SELECT_BY_PRODUCT } from "#lib/products.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ params }) => {
  /* Le segment est garanti par le matcher `kind` (src/params.ts). */
  const kind = kindBySlug(params.kind)!;
  const { data, error } = await supabase
    .from("lot")
    .select(LOT_PUBLIC_SELECT_BY_PRODUCT)
    .eq("product.kind", kind)
    /* Producteur masqué : ni lui ni ses produits au catalogue (pages accessibles par lien). */
    .eq("product.producer.hidden", false)
    .is("discontinued_at", null)
    .order("year", { ascending: false, nullsFirst: false });

  return {
    kind,
    lots: (data || []) as any[],
    error: error ? `Impossible de charger les ${PRODUCT_KINDS[kind].plural.toLowerCase()} pour le moment.` : null,
  };
};
