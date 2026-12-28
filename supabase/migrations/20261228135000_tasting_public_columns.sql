-- Notes internes et lieu des dégustations invisibles des visiteurs : la clé publique du site (rôle anon) ne
-- lit plus que les colonnes publiques de tasting. Un droit SELECT sur la table couvre toutes ses colonnes,
-- présentes et futures : on le retire, puis on accorde les colonnes une à une (comme pour lot,
-- 20261107130000).
-- À APPLIQUER APRÈS LE DÉPLOIEMENT DU CODE, qui liste ses colonnes (TASTING_PUBLIC_COLUMNS,
-- src/lib/publicData.ts) : l'ancien code (select=*) casserait les pages des dégustations.
-- Une nouvelle colonne publique de tasting s'ajoute ici et dans TASTING_PUBLIC_COLUMNS.
-- La policy de tasting_feedback, évaluée avec les droits de l'invité, ne lit que id et date.
-- Le rôle authenticated garde tous ses droits (la gestion lit notes et lieu).
-- Retour arrière : GRANT SELECT ON public.tasting TO anon;

REVOKE SELECT ON public.tasting FROM anon;
GRANT SELECT (id, name, date, start_time, price, capacity, description, is_private, live_position)
  ON public.tasting TO anon;

-- Un REVOKE sans effet (droit accordé par un autre rôle, ou via PUBLIC) ne lève qu'un avertissement :
-- on vérifie le résultat.
DO $$
BEGIN
  IF has_column_privilege('anon', 'public.tasting', 'notes', 'SELECT')
     OR has_column_privilege('anon', 'public.tasting', 'location', 'SELECT') THEN
    RAISE EXCEPTION 'anon lit encore tasting.notes ou tasting.location';
  END IF;
END $$;
