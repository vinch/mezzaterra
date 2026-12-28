-- Réservations en ligne : seulement par le serveur (/api/registration), après la vérification anti-robot.
-- register_for_tasting était ouverte à la clé publique du site : un script pouvait remplir une dégustation.
-- À APPLIQUER APRÈS LE DÉPLOIEMENT DU CODE, qui passe par la route serveur, et une fois
-- SUPABASE_SERVICE_ROLE_KEY vérifiée sur Vercel : sans elle, plus aucune réservation ne passerait. Une page
-- restée ouverte depuis l'ancienne version doit être rechargée pour réserver.
-- Retour arrière :
-- GRANT EXECUTE ON FUNCTION public.register_for_tasting(uuid, text, text, text, text, integer) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.register_for_tasting(uuid, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_for_tasting(uuid, text, text, text, text, integer) TO service_role;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.register_for_tasting(uuid, text, text, text, text, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon appelle encore register_for_tasting';
  END IF;
END $$;
