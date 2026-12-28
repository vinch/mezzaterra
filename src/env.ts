import { defineEnvVars } from "@sveltejs/kit/env";

/**
 * Variables d'environnement lues par l'application (rôle de chacune : env.example). Une variable absente
 * d'ici ne peut pas être importée de `$app/env/…`. Aucune n'est exigée au démarrage : sans celles de
 * Supabase, `src/lib/supabase.ts` le signale ; sans une autre, la fonction concernée (paiement, emails,
 * anti-robot…) est simplement désactivée.
 */
const optional = (value: string | undefined) => value;

export const variables = defineEnvVars({
  PUBLIC_SUPABASE_URL: { public: true, schema: optional },
  PUBLIC_SUPABASE_ANON_KEY: { public: true, schema: optional },
  PUBLIC_TURNSTILE_SITE_KEY: { public: true, schema: optional },
  SUPABASE_SERVICE_ROLE_KEY: { schema: optional },
  RESEND_API_KEY: { schema: optional },
  CAMPAIGN_FROM: { schema: optional },
  CONTACT_FROM: { schema: optional },
  CONTACT_TO: { schema: optional },
  TURNSTILE_SECRET_KEY: { schema: optional },
  STRIPE_SECRET_KEY: { schema: optional },
  STRIPE_WEBHOOK_SECRET: { schema: optional },
  STRIPE_ALLOW_TEST_EVENTS: { schema: optional },
});
