-- Boutique en ligne (phase B de la vente en ligne), fermée tant qu'un admin ne l'ouvre pas.
-- Le visiteur remplit un panier, choisit retrait ou livraison (codes postaux de la zone), puis paie
-- chez Stripe. La commande (web_order) réserve le stock le temps du paiement ; le webhook la
-- transforme en vente « Payée » (complete_web_order).

-- ——— Réglages de la boutique (une seule ligne) ———
CREATE TABLE IF NOT EXISTS public.shop_setting (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Interrupteur : fermée, la boutique n'apparaît qu'en aperçu (lien avec preview_token).
  enabled boolean NOT NULL DEFAULT false,
  preview_token uuid NOT NULL DEFAULT gen_random_uuid(),
  pickup_address text,
  delivery_fee numeric(10, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
  -- Livraison offerte à partir de ce montant de bouteilles ; NULL : jamais.
  free_delivery_from numeric(10, 2) CHECK (free_delivery_from > 0),
  -- Codes postaux livrés à domicile ; vide : retrait seulement.
  delivery_postcodes text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Départ : livraison à 5 €, offerte dès 100 €, à Écaussinnes (7190, 7191), Braine-le-Comte (7090) et
-- Soignies (7060 à 7063) ; retrait sans adresse publiée (convenue avec le client).
INSERT INTO public.shop_setting (id, delivery_fee, free_delivery_from, delivery_postcodes)
VALUES (true, 5, 100, '{7190,7191,7090,7060,7061,7062,7063}')
ON CONFLICT DO NOTHING;

ALTER TABLE public.shop_setting ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "shop_setting_admin_select" ON public.shop_setting;
CREATE POLICY "shop_setting_admin_select" ON public.shop_setting FOR SELECT TO authenticated USING (is_admin());
DROP POLICY IF EXISTS "shop_setting_admin_update" ON public.shop_setting;
CREATE POLICY "shop_setting_admin_update" ON public.shop_setting FOR UPDATE TO authenticated USING (is_admin()) WITH CHECK (is_admin());

-- Ce que le site public lit : la boutique est-elle ouverte (ou en aperçu avec ce jeton) ? Le jeton
-- d'aperçu lui-même n'est jamais renvoyé.
CREATE OR REPLACE FUNCTION public.public_shop_settings(p_preview uuid DEFAULT NULL)
RETURNS TABLE (open boolean, preview boolean, pickup_address text, delivery_fee numeric, free_delivery_from numeric,
               delivery_postcodes text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    s.enabled OR s.preview_token IS NOT DISTINCT FROM p_preview,
    NOT s.enabled AND s.preview_token IS NOT DISTINCT FROM p_preview,
    s.pickup_address,
    s.delivery_fee,
    s.free_delivery_from,
    s.delivery_postcodes
  FROM shop_setting s;
$$;
REVOKE ALL ON FUNCTION public.public_shop_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_shop_settings(uuid) TO anon, authenticated, service_role;

-- ——— Commandes en ligne ———
-- items : [{lot_id, quantity, price}], prix figés à la commande. Une commande « open » non expirée
-- réserve son stock ; « paid » a sa vente (sale_id) ; « expired » n'a jamais été payée.
CREATE TABLE IF NOT EXISTS public.web_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'expired')),
  expires_at timestamptz NOT NULL,
  items jsonb NOT NULL,
  fulfilment text NOT NULL CHECK (fulfilment IN ('pickup', 'delivery')),
  delivery_fee numeric(10, 2) NOT NULL DEFAULT 0,
  total numeric(10, 2) NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text NOT NULL,
  phone text,
  address_line_1 text,
  zip_code text,
  city text,
  note text,
  -- Passée en aperçu (boutique fermée) : à ne pas confondre avec une vraie commande.
  preview boolean NOT NULL DEFAULT false,
  stripe_session_id text UNIQUE,
  sale_id uuid REFERENCES public.sale (id)
);
CREATE INDEX IF NOT EXISTS web_order_open_idx ON public.web_order (expires_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS web_order_sale_id_idx ON public.web_order (sale_id);

ALTER TABLE public.web_order ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "web_order_admin_select" ON public.web_order;
CREATE POLICY "web_order_admin_select" ON public.web_order FOR SELECT TO authenticated USING (is_admin());

-- Bouteilles réservées par lot : commandes ouvertes dont le paiement n'a pas expiré.
CREATE OR REPLACE FUNCTION public.web_order_reserved()
RETURNS TABLE (lot_id uuid, quantity bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (i ->> 'lot_id')::uuid, sum((i ->> 'quantity')::int)
  FROM web_order o, jsonb_array_elements(o.items) AS i
  WHERE o.status = 'open' AND o.expires_at > now()
  GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION public.web_order_reserved() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_order_reserved() TO service_role;

-- Disponibilité publique : le stock moins les réservations en cours (même signature qu'avant).
CREATE OR REPLACE FUNCTION public.public_lot_availability()
RETURNS TABLE (lot_id uuid, in_stock boolean, low_stock boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    i.lot_id,
    coalesce(i.quantity_on_hand, 0) - coalesce(r.quantity, 0) > 0,
    coalesce(i.quantity_on_hand, 0) - coalesce(r.quantity, 0) BETWEEN 1 AND 6
  FROM inventory i
  LEFT JOIN web_order_reserved() r ON r.lot_id = i.lot_id
  WHERE i.lot_id IS NOT NULL;
$$;

-- ——— Création d'une commande (serveur, avant d'ouvrir le paiement Stripe) ———
-- p_order : fulfilment, first_name, last_name, email, phone, address_line_1, zip_code, city, note.
-- p_items : [{lot_id, quantity}] ; les prix viennent de la base. Refuse une boutique fermée (sauf
-- aperçu), un code postal hors zone, un lot sans prix, abandonné ou en stock insuffisant.
-- Renvoie {id, total, delivery_fee, items: [{lot_id, quantity, price}]}.
CREATE OR REPLACE FUNCTION public.create_web_order(p_order jsonb, p_items jsonb, p_preview uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  s shop_setting;
  v_fulfilment text := p_order ->> 'fulfilment';
  v_zip text := nullif(trim(coalesce(p_order ->> 'zip_code', '')), '');
  v_items jsonb;
  v_short text;
  v_fee numeric;
  v_total numeric;
  v_id uuid;
BEGIN
  SELECT * INTO s FROM shop_setting;
  -- IS NOT DISTINCT FROM : sans jeton (NULL), « = » donnerait NULL et laisserait passer.
  IF NOT (s.enabled OR s.preview_token IS NOT DISTINCT FROM p_preview) THEN
    RAISE EXCEPTION 'La vente en ligne n’est pas ouverte.';
  END IF;
  IF v_fulfilment NOT IN ('pickup', 'delivery') THEN
    RAISE EXCEPTION 'Choisissez le retrait ou la livraison.';
  END IF;
  IF v_fulfilment = 'delivery' AND (v_zip IS NULL OR NOT v_zip = ANY (s.delivery_postcodes)) THEN
    RAISE EXCEPTION 'Nous ne livrons pas encore à ce code postal : choisissez le retrait.';
  END IF;

  -- Une commande à la fois : deux paniers ne réservent pas les mêmes dernières bouteilles.
  PERFORM pg_advisory_xact_lock(hashtext('web_order'));

  WITH wanted AS (
    SELECT (i ->> 'lot_id')::uuid AS lot_id, sum((i ->> 'quantity')::int) AS quantity
    FROM jsonb_array_elements(p_items) AS i
    GROUP BY 1
  ), checked AS (
    SELECT w.lot_id, w.quantity, l.price,
           coalesce(inv.quantity_on_hand, 0) - coalesce(r.quantity, 0) AS available,
           -- Comme lotLabel : un lot = une année et un contenant (deux formats du même vin se distinguent).
           concat_ws(' ', p.name, coalesce(l.year, l.production_year),
                     '(' || trim_scale(l.volume_ml / 10.0) || ' cl)') AS label,
           l.id IS NOT NULL AND l.discontinued_at IS NULL AND l.price IS NOT NULL AND l.price > 0 AS sellable
    FROM wanted w
    LEFT JOIN lot l ON l.id = w.lot_id
    LEFT JOIN product p ON p.id = l.product_id
    LEFT JOIN inventory inv ON inv.lot_id = w.lot_id
    LEFT JOIN web_order_reserved() r ON r.lot_id = w.lot_id
  )
  SELECT
    jsonb_agg(jsonb_build_object('lot_id', lot_id, 'quantity', quantity, 'price', price) ORDER BY lot_id),
    string_agg(CASE WHEN NOT sellable THEN coalesce(nullif(label, ''), 'un produit') || ' (plus en vente)'
                    WHEN available < quantity THEN coalesce(nullif(label, ''), 'un produit') || ' (' || greatest(available, 0) || ' disponible' || CASE WHEN available > 1 THEN 's' ELSE '' END || ')'
               END, ', '),
    sum(price * quantity)
  INTO v_items, v_short, v_total
  FROM checked;

  IF v_items IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) AS i WHERE coalesce((i ->> 'quantity')::int, 0) < 1) THEN
    RAISE EXCEPTION 'Votre panier est vide.';
  END IF;
  IF v_short IS NOT NULL THEN
    RAISE EXCEPTION 'Stock insuffisant : %. Ajustez votre panier.', v_short;
  END IF;

  -- v_total : montant des bouteilles à ce stade ; la livraison est offerte à partir du seuil.
  v_fee := CASE WHEN v_fulfilment = 'delivery' AND (s.free_delivery_from IS NULL OR v_total < s.free_delivery_from)
                THEN s.delivery_fee ELSE 0 END;
  v_total := v_total + v_fee;

  INSERT INTO web_order (expires_at, items, fulfilment, delivery_fee, total, first_name, last_name, email, phone,
                         address_line_1, zip_code, city, note, preview)
  VALUES (
    -- Plus long que la session Stripe (31 min) : un paiement accepté a toujours son stock réservé.
    now() + interval '40 minutes', v_items, v_fulfilment, v_fee, v_total,
    trim(p_order ->> 'first_name'), trim(p_order ->> 'last_name'), lower(trim(p_order ->> 'email')),
    nullif(trim(coalesce(p_order ->> 'phone', '')), ''),
    CASE WHEN v_fulfilment = 'delivery' THEN nullif(trim(coalesce(p_order ->> 'address_line_1', '')), '') END,
    CASE WHEN v_fulfilment = 'delivery' THEN v_zip END,
    CASE WHEN v_fulfilment = 'delivery' THEN nullif(trim(coalesce(p_order ->> 'city', '')), '') END,
    nullif(trim(coalesce(p_order ->> 'note', '')), ''),
    NOT s.enabled
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'total', v_total, 'delivery_fee', v_fee, 'items', v_items);
END;
$$;
REVOKE ALL ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) TO service_role;

-- ——— Commande payée (webhook Stripe) → client, vente, paiement ———
-- Renvoie {outcome, is_new, sale_id} comme record_stripe_payment ; outcome :
--  - 'paid' : vente créée et passée à « Payée » (stock sorti, facture numérotée) ;
--  - 'stock_short' : le stock ne suffit plus (vente manuelle entre-temps) : vente créée « En attente »
--    avec son paiement, à régler à la main ;
--  - 'amount_mismatch' : montant différent du total de la commande : idem ;
--  - 'already_settled' : commande déjà payée par un autre paiement : celui-ci est à rembourser ;
--  - 'order_missing' : commande inconnue, rien d'enregistré, à rembourser.
CREATE OR REPLACE FUNCTION public.complete_web_order(p_order_id uuid, p_amount_cents integer, p_reference text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  o web_order;
  v_outcome text;
  v_customer uuid;
  v_sale uuid;
  v_note text;
BEGIN
  IF coalesce(trim(p_reference), '') = '' OR p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Paiement incomplet (référence ou montant manquant)';
  END IF;

  SELECT * INTO o FROM web_order WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'order_missing', 'is_new', true, 'sale_id', NULL);
  END IF;
  SELECT outcome INTO v_outcome FROM payment WHERE reference = p_reference;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', v_outcome, 'is_new', false, 'sale_id', o.sale_id);
  END IF;

  IF o.sale_id IS NULL THEN
    -- Un client existant (même email) garde ses coordonnées ; un nouveau reçoit l'adresse de livraison.
    v_customer := find_or_create_customer(o.first_name, o.last_name, o.email, o.phone, false);
    UPDATE customer SET
      address_line_1 = coalesce(address_line_1, o.address_line_1),
      zip_code = coalesce(zip_code, o.zip_code),
      city = coalesce(city, o.city)
    WHERE id = v_customer AND address_line_1 IS NULL;

    v_note := concat_ws(' · ',
      'Commande en ligne' || CASE WHEN o.preview THEN ' (aperçu)' ELSE '' END,
      CASE WHEN o.fulfilment = 'delivery'
           THEN 'Livraison : ' || concat_ws(', ', o.address_line_1, concat_ws(' ', o.zip_code, o.city))
           ELSE 'Retrait' END,
      CASE WHEN o.phone IS NOT NULL THEN 'Tél. ' || o.phone END,
      o.note);

    INSERT INTO sale (date, customer_id, status, total_price, note, payment_method)
    VALUES (brussels_today(), v_customer, 'pending', o.total, v_note, 'stripe')
    RETURNING id INTO v_sale;

    INSERT INTO sale_item (sale_id, lot_id, quantity, price)
    SELECT v_sale, (i ->> 'lot_id')::uuid, (i ->> 'quantity')::int, (i ->> 'price')::numeric
    FROM jsonb_array_elements(o.items) AS i;
    IF o.delivery_fee > 0 THEN
      INSERT INTO sale_item (sale_id, lot_id, quantity, price, note) VALUES (v_sale, NULL, 1, o.delivery_fee, 'Livraison');
    END IF;

    UPDATE web_order SET status = 'paid', sale_id = v_sale WHERE id = o.id;

    v_outcome := CASE
      WHEN round(o.total * 100) <> p_amount_cents THEN 'amount_mismatch'
      WHEN EXISTS (
        SELECT 1
        FROM jsonb_array_elements(o.items) AS i
        LEFT JOIN inventory inv ON inv.lot_id = (i ->> 'lot_id')::uuid
        WHERE coalesce(inv.quantity_on_hand, 0) < (i ->> 'quantity')::int
      ) THEN 'stock_short'
      ELSE 'paid'
    END;
  ELSE
    -- Commande déjà payée (autre paiement) : celui-ci est en double.
    v_sale := o.sale_id;
    v_outcome := 'already_settled';
  END IF;

  INSERT INTO payment (sale_id, amount, date, method, reference, outcome)
  VALUES (v_sale, p_amount_cents / 100.0, brussels_today(), 'stripe', p_reference, v_outcome);
  IF v_outcome = 'paid' THEN
    PERFORM set_sale_status(v_sale, 'paid', 'stripe');
  END IF;
  RETURN jsonb_build_object('outcome', v_outcome, 'is_new', true, 'sale_id', v_sale);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_web_order(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_web_order(uuid, integer, text) TO service_role;

-- Paiement abandonné (session Stripe expirée) : la réservation est libérée tout de suite.
CREATE OR REPLACE FUNCTION public.expire_web_order(p_order_id uuid)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  UPDATE web_order SET status = 'expired' WHERE id = p_order_id AND status = 'open';
$$;
REVOKE ALL ON FUNCTION public.expire_web_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_web_order(uuid) TO service_role;
