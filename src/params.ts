import { defineParams } from "@sveltejs/kit/params";
import { kindBySlug } from "#lib/productKinds.ts";

export const params = defineParams({
  /** Catalogues publics par type de produit : `/vins`, `/huiles`. */
  kind: (param) => (kindBySlug(param) === null ? undefined : param),
});
