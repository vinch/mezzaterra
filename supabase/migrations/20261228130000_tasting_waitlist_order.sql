-- Liste d'attente respectée : une place qui se libère n'est plus prise par le suivant qui réserve en ligne.
--
-- 1. tasting_seats_held : places libres gardées pour la liste d'attente. Seuls comptent ceux qui tiennent
--    dans les places libres : un groupe de 6 en attente ne bloque pas les 2 dernières places.
-- 2. register_for_tasting les retire des places disponibles, et répond « waitlist » (et non
--    « already_registered ») à qui est déjà en liste d'attente.
-- 3. tasting_availability les retire des places restantes annoncées sur le site (seats_left) : on ne
--    promet pas une place à quelqu'un qui ira en liste d'attente. seats_taken et capacity ne changent pas.
-- La gestion confirme comme avant (confirm_tasting_registration, capacité dépassable), ou retire une
-- personne de la liste (statut « cancelled »).
-- À appliquer avant de déployer le code ; l'ancien code marche avec.

CREATE OR REPLACE FUNCTION public.tasting_seats_held(p_tasting_id uuid, p_free integer)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  -- Ajoutée depuis à la main aux participants, une personne en attente a déjà sa place.
  SELECT coalesce(sum(r.seats), 0)::integer
  FROM tasting_registration r
  WHERE r.tasting_id = p_tasting_id AND r.status = 'waitlist' AND r.seats <= p_free
    AND NOT EXISTS (
      SELECT 1 FROM tasting_customer tc
      WHERE tc.tasting_id = p_tasting_id
        AND tc.customer_id = registration_customer_match(p_tasting_id, r.first_name, r.last_name, r.email)
    );
$$;

-- Interne, comme tasting_seats_taken : appelée par les fonctions SECURITY DEFINER ci-dessous.
REVOKE ALL ON FUNCTION public.tasting_seats_held(uuid, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tasting_availability(p_tasting_id uuid)
RETURNS TABLE (capacity integer, seats_taken integer, seats_left integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  -- MATERIALIZED : les places prises, comptées une seule fois.
  WITH seats AS MATERIALIZED (
    SELECT t.capacity, tasting_seats_taken(t.id) AS taken FROM tasting t WHERE t.id = p_tasting_id
  )
  SELECT capacity, taken, greatest(capacity - taken - tasting_seats_held(p_tasting_id, capacity - taken), 0)
  FROM seats
  WHERE capacity IS NOT NULL
  UNION ALL
  SELECT capacity, taken, NULL FROM seats WHERE capacity IS NULL;
$$;

CREATE OR REPLACE FUNCTION public.register_for_tasting(
  p_tasting_id uuid,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_seats integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_capacity integer;
  v_date date;
  v_private boolean;
  v_status text;
  v_id uuid;
  v_free integer;
  v_match uuid;
  v_before integer := 0;
  v_after integer := p_seats;
  v_email text := lower(trim(coalesce(p_email, '')));
BEGIN
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'invalid_email';
  END IF;
  IF coalesce(trim(p_first_name), '') = '' THEN
    RAISE EXCEPTION 'invalid_name';
  END IF;
  IF coalesce(p_seats, 0) < 1 OR p_seats > 10 THEN
    RAISE EXCEPTION 'invalid_seats';
  END IF;

  SELECT capacity, date, is_private INTO v_capacity, v_date, v_private FROM tasting WHERE id = p_tasting_id FOR UPDATE;
  -- Une dégustation privée n'accepte pas d'inscription publique.
  IF NOT FOUND OR v_private THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Date du jour à Bruxelles : entre minuit et 1–2 h, current_date (UTC) est encore la veille.
  IF v_date < brussels_today() THEN
    RAISE EXCEPTION 'past';
  END IF;

  -- Déjà inscrit avec cette adresse : « confirmed » d'abord s'il y a plusieurs réservations.
  SELECT status INTO v_status FROM tasting_registration
  WHERE tasting_id = p_tasting_id AND lower(email) = v_email AND status <> 'cancelled'
  ORDER BY status
  LIMIT 1;
  IF FOUND THEN
    RETURN CASE v_status WHEN 'waitlist' THEN 'waitlist' ELSE 'already_registered' END;
  END IF;

  -- Déjà participant (ajouté à la main) : ses places deviennent celles de ses réservations, la
  -- nouvelle comprise, au lieu de s'y ajouter.
  IF v_capacity IS NOT NULL THEN
    v_match := registration_customer_match(p_tasting_id, p_first_name, p_last_name, v_email);
    IF v_match IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM tasting_customer WHERE tasting_id = p_tasting_id AND customer_id = v_match) THEN
        v_before := participant_seats(p_tasting_id, v_match);
      END IF;
      v_after := p_seats + coalesce((
        SELECT sum(seats) FROM tasting_registration
        WHERE tasting_id = p_tasting_id AND customer_id = v_match AND status = 'confirmed'
      ), 0);
    END IF;
  END IF;

  -- Les places libres vont d'abord à ceux qui attendent.
  v_status := 'confirmed';
  IF v_capacity IS NOT NULL THEN
    v_free := v_capacity - tasting_seats_taken(p_tasting_id);
    -- Aucune place en plus (participant ajouté à la main qui réserve la sienne) : rien n'est pris à la file.
    IF v_after - v_before > least(v_free, greatest(v_free - tasting_seats_held(p_tasting_id, v_free), 0)) THEN
      v_status := 'waitlist';
    END IF;
  END IF;

  INSERT INTO tasting_registration (tasting_id, first_name, last_name, email, phone, seats, status)
  VALUES (
    p_tasting_id,
    trim(p_first_name),
    nullif(trim(coalesce(p_last_name, '')), ''),
    v_email,
    nullif(trim(coalesce(p_phone, '')), ''),
    p_seats,
    v_status
  )
  RETURNING id INTO v_id;

  -- Best effort : la réservation compte même si le rattachement échoue (la gestion propose alors
  -- « Ajouter aux participants »).
  IF v_status = 'confirmed' THEN
    BEGIN
      PERFORM link_registration_to_customer(v_id);
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  -- Best effort : une contrainte inattendue sur email_subscriber ne doit pas bloquer l'inscription.
  BEGIN
    INSERT INTO email_subscriber (email, source) VALUES (v_email, 'registration') ON CONFLICT DO NOTHING;
  EXCEPTION WHEN others THEN
    NULL;
  END;

  RETURN v_status;
END;
$$;

-- Le serveur (/api/registration) l'appelle avec la clé service_role.
GRANT EXECUTE ON FUNCTION public.register_for_tasting(uuid, text, text, text, text, integer) TO service_role;
