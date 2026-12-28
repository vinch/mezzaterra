import { loadTasting } from "#lib/publicData.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ params }) => loadTasting(params.id);
