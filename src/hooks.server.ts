import { redirect } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";

/** Anciennes adresses : les favoris, les liens des e-mails envoyés et les QR codes imprimés restent valides. */
const MOVED: [from: string, to: string][] = [
  // Gestion, d'avant les huiles d'olive.
  ["/manage/wines", "/manage/products"],
  ["/manage/wineries", "/manage/producers"],
  ["/manage/grapes", "/manage/varieties"],
  // Site public, en français.
  ["/tastings", "/degustations"],
];

export const handle: Handle = async ({ event, resolve }) => {
  const { pathname, search } = event.url;
  for (const [from, to] of MOVED) {
    if (pathname === from || pathname.startsWith(`${from}/`)) redirect(308, to + pathname.slice(from.length) + search);
  }
  /* La gestion ne s'affiche jamais dans le cadre d'un autre site : pas de clic piégé sur « Autoriser » ou « Supprimer ». */
  const response = await resolve(event);
  if (pathname === "/manage" || pathname.startsWith("/manage/")) {
    response.headers.set("content-security-policy", "frame-ancestors 'none'");
    response.headers.set("x-frame-options", "DENY");
  }
  return response;
};
