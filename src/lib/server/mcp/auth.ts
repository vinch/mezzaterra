import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { env as publicEnv } from "$env/dynamic/public";
import type { Database } from "$lib/database.types";

/**
 * Authentification du serveur MCP : Supabase Auth est le serveur OAuth 2.1 (Authentication > OAuth
 * Server dans le tableau de bord), l'admin s'y connecte avec son compte habituel et consent sur
 * /manage/oauth/consent. Le jeton reçu est un jeton utilisateur Supabase ordinaire : les requêtes
 * des outils passent par la RLS et is_admin(), comme dans la gestion, sans clé service_role.
 */

/** Chemin du serveur MCP, sur le domaine du site. */
export const MCP_PATH = "/api/mcp";

function supabaseUrl(): string {
  const url = publicEnv.PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("PUBLIC_SUPABASE_URL manquant");
  return url.replace(/\/$/, "");
}

/** Serveur d'autorisation (émetteur des jetons) : Supabase Auth du projet. */
export function authorizationServer(): string {
  return `${supabaseUrl()}/auth/v1`;
}

/** Client Supabase au nom de l'utilisateur du jeton : la RLS s'applique. */
export function userClient(token: string): SupabaseClient<Database> {
  return createClient<Database>(supabaseUrl(), publicEnv.PUBLIC_SUPABASE_ANON_KEY ?? "", {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Messages d'erreur en ASCII : ils sont recopiés dans l'en-tête HTTP WWW-Authenticate.
 *
 * Vérifie le jeton auprès de Supabase (signature par JWKS avec des clés asymétriques, sinon appel à
 * Auth) et exige un compte admin : un compte sans accès à la gestion n'a pas non plus le MCP.
 */
export const verifier: OAuthTokenVerifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const supabase = userClient(token);
    /* En parallèle : un jeton invalide fait aussi échouer is_admin, rien n'est perdu. */
    const [{ data, error }, { data: admin, error: adminError }] = await Promise.all([
      supabase.auth.getClaims(token),
      supabase.rpc("is_admin"),
    ]);
    const claims = data?.claims;
    if (error || !claims?.sub || typeof claims.exp !== "number") {
      throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid or expired token");
    }
    if (adminError) throw new OAuthError(OAuthErrorCode.ServerError, "Admin check failed");
    if (!admin) throw new OAuthError(OAuthErrorCode.InvalidToken, "This account has no access to Mezzaterra management");
    return {
      token,
      clientId: typeof claims.client_id === "string" ? claims.client_id : "supabase",
      scopes: [],
      expiresAt: claims.exp,
      extra: { userId: claims.sub, email: claims.email },
    };
  },
};

/** Document RFC 9728 qui indique aux clients MCP où se connecter. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [authorizationServer()],
    bearer_methods_supported: ["header"],
    resource_name: "Mezzaterra",
  };
}

export function protectedResourceMetadataUrl(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
}
