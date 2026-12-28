import { bearerAuthChallengeResponse, createMcpHandler, verifyBearerToken } from "@modelcontextprotocol/server";
import type { RequestHandler } from "./$types";
import { protectedResourceMetadataUrl, userClient, verifier } from "#lib/server/mcp/auth.ts";
import { createMezzaterraServer } from "#lib/server/mcp/tools.ts";

/**
 * Serveur MCP Mezzaterra (Streamable HTTP, sans session) : connecteur à ajouter dans Claude avec
 * l'URL https://<domaine>/api/mcp. Sans jeton valide d'un admin, réponse 401 avec l'adresse du
 * document de découverte OAuth (/.well-known/oauth-protected-resource/api/mcp). Voir
 * src/lib/server/mcp/auth.ts pour la connexion et tools.ts pour les outils.
 */

const handler = createMcpHandler(({ authInfo, requestInfo }) =>
  createMezzaterraServer(userClient(authInfo!.token), new URL(requestInfo!.url).origin),
);

const serve: RequestHandler = async ({ request, url }) => {
  const resourceMetadataUrl = protectedResourceMetadataUrl(url.origin);
  try {
    const authInfo = await verifyBearerToken(request.headers.get("authorization"), { verifier, resourceMetadataUrl });
    return await handler.fetch(request, { authInfo });
  } catch (e) {
    return bearerAuthChallengeResponse(e, { resourceMetadataUrl });
  }
};

export const GET = serve;
export const POST = serve;
export const DELETE = serve;
