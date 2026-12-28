import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { authorizationServer } from "#lib/server/mcp/auth.ts";

/**
 * Métadonnées du serveur d'autorisation (RFC 8414) recopiées de Supabase Auth : certains clients MCP
 * les cherchent sur le domaine du serveur MCP au lieu de suivre oauth-protected-resource.
 */
export const GET: RequestHandler = async ({ fetch }) => {
  const issuer = new URL(authorizationServer());
  const res = await fetch(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`);
  if (!res.ok) error(502, "Métadonnées OAuth de Supabase indisponibles");
  return Response.json(await res.json(), {
    headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" },
  });
};
