-- Déroulé modifié pendant la soirée : tasting.live_position est le rang du produit servi. Ajouter, retirer
-- ou déplacer un autre produit décalait ce rang : Piloter et les téléphones passaient au mauvais vin.
-- save_tasting garde désormais le rang sur le produit servi.
-- À appliquer avant de déployer le code ; l'ancien code marche avec.
-- Même signature : les droits de la fonction sont conservés.

CREATE OR REPLACE FUNCTION "public"."save_tasting"("p_tasting_id" "uuid", "p_tasting" "jsonb", "p_lot_ids" "uuid"[], "p_added_customer_ids" "uuid"[], "p_removed_customer_ids" "uuid"[], "p_seats" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v tasting := jsonb_populate_record(NULL::tasting, p_tasting);
  v_id uuid;
  v_served uuid;
BEGIN
  PERFORM assert_admin();

  IF p_tasting_id IS NULL THEN
    INSERT INTO tasting (name, date, location, notes, start_time, price, capacity, description, is_private)
    VALUES (v.name, v.date, v.location, v.notes, v.start_time, v.price, v.capacity, v.description, coalesce(v.is_private, false))
    RETURNING id INTO v_id;
  ELSE
    UPDATE tasting SET
      name = v.name, date = v.date, location = v.location, notes = v.notes, start_time = v.start_time,
      price = v.price, capacity = v.capacity, description = v.description, is_private = coalesce(v.is_private, false)
    WHERE id = p_tasting_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dégustation introuvable';
    END IF;
    v_id := p_tasting_id;
  END IF;

  -- Produit servi en ce moment (mode live), d'après son rang dans l'ancien déroulé.
  SELECT s.lot_id INTO v_served
  FROM (
    SELECT tl.lot_id, row_number() OVER (ORDER BY tl."order") - 1 AS rank FROM tasting_lot tl WHERE tl.tasting_id = v_id
  ) s
  JOIN tasting t ON t.id = v_id AND t.live_position = s.rank;

  DELETE FROM tasting_lot WHERE tasting_id = v_id;
  INSERT INTO tasting_lot (tasting_id, lot_id, "order")
  SELECT v_id, w.id, w.ord FROM unnest(p_lot_ids) WITH ORDINALITY AS w(id, ord);

  -- Son rang a pu changer : la soirée reste sur lui. Retiré du déroulé, le rang ne bouge pas.
  UPDATE tasting SET live_position = array_position(p_lot_ids, v_served) - 1
  WHERE id = v_id AND v_served = ANY (p_lot_ids)
    AND live_position IS DISTINCT FROM array_position(p_lot_ids, v_served) - 1;

  DELETE FROM tasting_customer WHERE tasting_id = v_id AND customer_id = ANY (p_removed_customer_ids);
  INSERT INTO tasting_customer (tasting_id, customer_id)
  SELECT DISTINCT v_id, c FROM unnest(p_added_customer_ids) AS c
  ON CONFLICT DO NOTHING;
  -- Au-delà de 10 places : refusé par le CHECK de tasting_customer.seats. 0 reste réservé au « J'en
  -- veux », et un inscrit en ligne garde les places de sa réservation (participant_seats les ignorerait).
  UPDATE tasting_customer tc SET seats = (p_seats ->> tc.customer_id::text)::integer
  WHERE tc.tasting_id = v_id AND p_seats ? tc.customer_id::text
    AND (p_seats ->> tc.customer_id::text)::integer >= 1
    AND tc.seats IS DISTINCT FROM (p_seats ->> tc.customer_id::text)::integer
    AND NOT EXISTS (
      SELECT 1 FROM tasting_registration r
      WHERE r.tasting_id = v_id AND r.customer_id = tc.customer_id AND r.status = 'confirmed'
    );

  RETURN v_id;
END;
$$;
