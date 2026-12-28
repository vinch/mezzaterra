import { loadTasting } from "#lib/publicData.ts";
import { productsRevealed } from "#lib/dates.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ params }) => loadTasting(params.id, { reveal: productsRevealed });
