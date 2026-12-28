import type { RequestHandler } from "./$types";
import { protectedResourceMetadata } from "#lib/server/mcp/auth.ts";

/**
 * Découverte OAuth du serveur MCP (RFC 9728), à la racine et au chemin du serveur
 * (/.well-known/oauth-protected-resource/api/mcp) : indique Supabase Auth comme serveur d'autorisation.
 */
export const GET: RequestHandler = ({ url }) =>
  Response.json(protectedResourceMetadata(url.origin), { headers: { "access-control-allow-origin": "*" } });
