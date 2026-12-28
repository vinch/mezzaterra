import { error, redirect } from "@sveltejs/kit";
import { isUuid } from "#lib/publicData.ts";
import { kindBySlug, kindOf, lotHref } from "#lib/productKinds.ts";
import { supabase } from "#lib/supabase.ts";
import { compareLotsByStyle, groupFormats, LOT_PUBLIC_COLUMNS, LOT_PUBLIC_SELECT, LOT_PUBLIC_SELECT_BY_PRODUCT } from "#lib/products.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ params, url }) => {
  if (!isUuid(params.id)) throw error(404, "Page introuvable");
  const { data: lot, error: fetchError } = await supabase
    .from("lot")
    .select(LOT_PUBLIC_SELECT)
    .eq("id", params.id)
    .is("discontinued_at", null)
    .maybeSingle();

  if (fetchError) throw error(500, "Impossible de charger ce produit");
  const v = lot as any;
  /* Sans son produit (illisible ou absent), le lot n'a rien à montrer. */
  if (!v?.product) throw error(404, "Produit introuvable");
  /* Une huile ouverte sous /vins (ou l'inverse) : vers la bonne adresse. */
  if (kindOf(v.product) !== kindBySlug(params.kind)) throw redirect(301, lotHref(v) + url.search);
  const producerId = v.product?.producer_id ?? v.product?.producer?.id;

  /* Autres lots du même produit (contenants et années) + autres produits du producteur. */
  const [siblingsRes, producerRes] = await Promise.all([
    supabase
      .from("lot")
      .select(LOT_PUBLIC_COLUMNS)
      .eq("product_id", v.product_id)
      .neq("id", v.id)
      .is("discontinued_at", null)
      .order("year", { ascending: false }),
    producerId
      ? supabase
          .from("lot")
          .select(LOT_PUBLIC_SELECT_BY_PRODUCT)
          .neq("product_id", v.product_id)
          .eq("product.producer_id", producerId)
          .is("discontinued_at", null)
      : Promise.resolve({ data: [] }),
  ]);

  /* Une carte par produit du producteur : son année la plus récente, tous ses contenants ensemble. */
  const others = groupFormats((producerRes.data || []) as any[]).sort((a, b) => compareLotsByStyle(a.lot, b.lot));
  const fromProducer = others.filter((g, i) => others.findIndex((o) => o.lot.product_id === g.lot.product_id) === i);

  /* Contenants de la même année (celui-ci compris), puis une entrée par autre année (son plus petit contenant). */
  const [current, ...otherYears] = groupFormats([v, ...((siblingsRes.data || []) as any[])]);

  return {
    lot: v,
    formats: current.formats,
    siblings: otherYears.map((g) => g.lot),
    fromProducer: fromProducer.slice(0, 6),
  };
};
