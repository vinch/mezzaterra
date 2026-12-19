import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { protectedResourceMetadata } from "$lib/server/mcp/auth";

/**
 * Découverte OAuth du serveur MCP (RFC 9728), à la racine et au chemin du serveur
 * (/.well-known/oauth-protected-resource/api/mcp) : indique Supabase Auth comme serveur d'autorisation.
 */
export const GET: RequestHandler = ({ url }) =>
  json(protectedResourceMetadata(url.origin), { headers: { "access-control-allow-origin": "*" } });
