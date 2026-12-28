-- Inscription de l'accueil : seulement par le serveur (/api/newsletter), après la vérification anti-robot.
-- email_subscriber était ouverte en écriture à la clé publique du site : un script pouvait la remplir, ou
-- réabonner une adresse désinscrite (voir 20261107150000).
-- À APPLIQUER APRÈS LE DÉPLOIEMENT DU CODE, et une fois SUPABASE_SERVICE_ROLE_KEY vérifiée sur Vercel : sans
-- elle, plus aucune inscription de l'accueil ne passerait. Les inscriptions aux dégustations ne changent pas
-- (register_for_tasting est SECURITY DEFINER).
-- Retour arrière : GRANT INSERT ON public.email_subscriber TO anon, authenticated;

REVOKE INSERT ON public.email_subscriber FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.email_subscriber TO service_role;

DO $$
BEGIN
  IF has_table_privilege('anon', 'public.email_subscriber', 'INSERT') THEN
    RAISE EXCEPTION 'anon écrit encore dans email_subscriber';
  END IF;
END $$;
