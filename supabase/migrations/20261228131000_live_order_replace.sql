-- Commande de la soirée en direct :
-- 1. Réponse perdue : l'invité voit « Impossible de confirmer », change son panier et confirme de nouveau.
--    La demande déjà reçue est remplacée au lieu d'en créer une seconde qui reprend les mêmes bouteilles.
--    Déjà transformée en vente entre-temps, seules les bouteilles en plus font une nouvelle demande.
-- 2. Une commande ne se confirme pas avant le jour de la dégustation (elle reste possible après).
-- À APPLIQUER AVANT DE DÉPLOYER LE CODE : le nouveau code garde la clé d'un panier modifié, que l'ancienne
-- fonction prendrait pour une simple répétition (la modification serait perdue). L'ancien code, qui change
-- de clé avec le panier, marche avec la nouvelle fonction.
-- Même signature : les droits de la fonction sont conservés.

CREATE OR REPLACE FUNCTION "public"."save_live_preorder"("p_tasting_id" "uuid", "p_guest_id" "uuid", "p_items" "jsonb", "p_first_name" "text" DEFAULT NULL::"text", "p_last_name" "text" DEFAULT NULL::"text", "p_email" "text" DEFAULT NULL::"text", "p_phone" "text" DEFAULT NULL::"text", "p_confirm" boolean DEFAULT false, "p_request_key" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_raw jsonb := coalesce(p_items, '[]'::jsonb);
  v_confirm boolean := coalesce(p_confirm, false);
  v_items jsonb;
  v_draft live_preorder;
  v_id uuid;
  v_wish wish_request;
  v_key uuid := p_request_key;
  v_known uuid;
  v_reduced constant text := 'A ensuite réduit sa commande sur son téléphone : à voir avec lui.';
BEGIN
  IF p_tasting_id IS NULL OR p_guest_id IS NULL THEN
    RAISE EXCEPTION 'Dégustation ou invité manquant.';
  END IF;
  IF jsonb_typeof(v_raw) <> 'array' THEN
    RAISE EXCEPTION 'Pré-commande illisible.';
  END IF;
  IF jsonb_path_exists(v_raw, 'strict $[*] ? (@.type() != "object")') THEN
    RAISE EXCEPTION 'Pré-commande illisible.';
  END IF;
  IF jsonb_path_exists(v_raw, '$[*] ? (!(exists(@.lot_id)))') THEN
    RAISE EXCEPTION 'Cette page date d''une ancienne version : rechargez-la.';
  END IF;
  -- Un invité à la fois : deux appels simultanés (double clic, deux onglets) passent l'un après l'autre.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tasting_id::text || ':' || p_guest_id::text, 0));

  -- Une ligne par produit de la dégustation, quantités entières de 1 à 60 ; le reste est ignoré.
  SELECT coalesce(jsonb_agg(jsonb_build_object('lot_id', l.vid, 'quantity', l.qty) ORDER BY l.vid), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT (e ->> 'lot_id')::uuid AS vid, least(sum((e ->> 'quantity')::int), 60) AS qty
    FROM jsonb_array_elements(v_raw) e
    WHERE pg_input_is_valid(e ->> 'lot_id', 'uuid')
      AND (e ->> 'quantity') ~ '^[0-9]{1,3}$'
      AND (e ->> 'quantity')::int > 0
    GROUP BY 1
  ) l
  WHERE EXISTS (
    SELECT 1 FROM tasting_lot tl WHERE tl.tasting_id = p_tasting_id AND tl.lot_id = l.vid
  );

  -- Confirmation déjà reçue (réponse perdue puis nouvel essai, double clic, enregistrement qui la suit) :
  -- le téléphone garde sa clé tant qu'il n'a pas la réponse, même si l'invité change son panier.
  -- Une demande déjà traitée a une suite, dont la clé se déduit de la sienne : elle se retrouve pareil.
  WHILE v_key IS NOT NULL LOOP
    SELECT * INTO v_wish FROM wish_request w WHERE w.request_key = v_key FOR UPDATE;
    EXIT WHEN NOT FOUND;
    -- Clé d'un autre invité (cas anormal) : la nouvelle demande s'en passe.
    IF v_wish.tasting_id IS DISTINCT FROM p_tasting_id OR v_wish.guest_id IS DISTINCT FROM p_guest_id THEN
      v_key := NULL;
      EXIT;
    END IF;
    v_known := v_wish.id;

    -- Pas encore traitée : la même demande, avec les coordonnées à jour. Une nouvelle confirmation la
    -- remplace par le panier du moment ; un simple enregistrement ne change rien à ce qui est commandé.
    IF v_wish.status = 'new' THEN
      UPDATE wish_request SET
        first_name = coalesce(nullif(left(trim(coalesce(p_first_name, '')), 120), ''), first_name),
        last_name = coalesce(nullif(left(trim(coalesce(p_last_name, '')), 120), ''), last_name),
        email = coalesce(nullif(left(lower(trim(coalesce(p_email, ''))), 200), ''), email),
        phone = coalesce(nullif(left(trim(coalesce(p_phone, '')), 60), ''), phone),
        items = CASE WHEN v_confirm AND jsonb_array_length(v_items) > 0 THEN v_items ELSE items END
      WHERE id = v_wish.id;
      v_items := '[]'::jsonb;
      EXIT;
    END IF;

    IF v_wish.status = 'done' THEN
      -- Devenue une vente : seules les bouteilles en plus font une nouvelle demande. Moins de bouteilles :
      -- la vente ne change pas toute seule, l'animateur le lit sur la demande.
      IF v_confirm AND coalesce(v_wish.message, '') NOT LIKE '%' || v_reduced || '%' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_wish.items) o
        WHERE (o ->> 'quantity')::int > coalesce((
          SELECT sum((n ->> 'quantity')::int) FROM jsonb_array_elements(v_items) n WHERE n ->> 'lot_id' = o ->> 'lot_id'
        ), 0)
      ) THEN
        UPDATE wish_request SET message = concat_ws(' — ', message, v_reduced) WHERE id = v_wish.id;
      END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('lot_id', d.lot_id, 'quantity', d.qty) ORDER BY d.lot_id), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT n ->> 'lot_id' AS lot_id,
          (n ->> 'quantity')::int - coalesce((
            SELECT sum((o ->> 'quantity')::int) FROM jsonb_array_elements(v_wish.items) o WHERE o ->> 'lot_id' = n ->> 'lot_id'
          ), 0) AS qty
        FROM jsonb_array_elements(v_items) n
      ) d
      WHERE d.qty > 0;
    ELSIF v_wish.items = v_items THEN
      -- Ignorée par la gestion : la même commande renvoyée ne revient pas, une autre repart entière.
      v_items := '[]'::jsonb;
    END IF;
    EXIT WHEN jsonb_array_length(v_items) = 0;
    v_key := md5(v_key::text || ' suite')::uuid;
  END LOOP;
  IF v_known IS NOT NULL AND (NOT v_confirm OR jsonb_array_length(v_items) = 0) THEN
    DELETE FROM live_preorder WHERE tasting_id = p_tasting_id AND guest_id = p_guest_id;
    RETURN v_known;
  END IF;
  -- Comme les notes, une pré-commande ne s'enregistre qu'autour de la soirée : pas de lignes laissées
  -- dans Piloter par n'importe qui à n'importe quelle date. La confirmation, elle, reste possible après.
  IF NOT v_confirm AND NOT EXISTS (
    SELECT 1 FROM tasting t WHERE t.id = p_tasting_id AND t.date BETWEEN current_date - 1 AND current_date + 1
  ) THEN
    RETURN NULL;
  END IF;
  -- La sélection n'est dévoilée qu'à la soirée : pas de commande avant le jour même.
  IF v_confirm AND EXISTS (SELECT 1 FROM tasting t WHERE t.id = p_tasting_id AND t.date > brussels_today()) THEN
    RAISE EXCEPTION 'Les commandes ouvrent le jour de la dégustation.';
  END IF;

  IF jsonb_array_length(v_items) = 0 THEN
    IF v_confirm THEN
      RAISE EXCEPTION 'La pré-commande est vide.';
    END IF;
    DELETE FROM live_preorder WHERE tasting_id = p_tasting_id AND guest_id = p_guest_id;
    RETURN NULL;
  END IF;

  -- Coordonnées : celles du téléphone, qui les renvoie toutes à chaque fois (un champ vidé est effacé).
  INSERT INTO live_preorder (tasting_id, guest_id, first_name, last_name, email, phone, items)
  VALUES (
    p_tasting_id,
    p_guest_id,
    nullif(left(trim(coalesce(p_first_name, '')), 120), ''),
    nullif(left(trim(coalesce(p_last_name, '')), 120), ''),
    nullif(left(lower(trim(coalesce(p_email, ''))), 200), ''),
    nullif(left(trim(coalesce(p_phone, '')), 60), ''),
    v_items
  )
  ON CONFLICT (tasting_id, guest_id) DO UPDATE SET
    items = EXCLUDED.items,
    first_name = EXCLUDED.first_name,
    last_name = EXCLUDED.last_name,
    email = EXCLUDED.email,
    phone = EXCLUDED.phone,
    updated_at = now()
  RETURNING * INTO v_draft;

  IF NOT v_confirm THEN
    RETURN NULL;
  END IF;

  -- Sans prénom ni contact, les contraintes de wish_request refusent la demande et tout est annulé.
  INSERT INTO wish_request (tasting_id, source, guest_id, first_name, last_name, email, phone, items, request_key)
  VALUES (p_tasting_id, 'live', p_guest_id, v_draft.first_name, v_draft.last_name, v_draft.email, v_draft.phone, v_draft.items, v_key)
  RETURNING id INTO v_id;
  DELETE FROM live_preorder WHERE tasting_id = p_tasting_id AND guest_id = p_guest_id;

  RETURN v_id;
END;
$_$;
