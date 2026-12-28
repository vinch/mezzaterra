import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { SHOP_PREVIEW_COOKIE, shopState } from "#lib/server/shop.ts";
import { isUuid } from "#lib/publicData.ts";

/**
 * Aperçu de la boutique fermée (lien « Tester la boutique » de /manage/shop) : ?t=<jeton> pose un
 * cookie de 30 jours qui ouvre la boutique pour ce navigateur seulement ; ?fin le retire.
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
  if (url.searchParams.has("fin")) {
    cookies.delete(SHOP_PREVIEW_COOKIE, { path: "/" });
    redirect(303, "/");
  }
  const token = url.searchParams.get("t") ?? "";
  if (isUuid(token) && (await shopState(cookies, token)).preview) {
    cookies.set(SHOP_PREVIEW_COOKIE, token, { path: "/", httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 30 });
  }
  redirect(303, "/vins");
};
