-- Boutique en ligne : paiement en ligne (Stripe) ou à la remise (espèces, Payconiq, virement), au choix
-- de l'admin. Au départ, et tant que Stripe n'est pas branché : à la remise.
--
-- Payée à la remise, une commande ne passe pas par Stripe : create_web_order la crée « placed » et en
-- fait tout de suite une vente « En attente » (sans mode de paiement), qui réserve son stock jusqu'à
-- ce qu'elle soit payée ou livrée (stock sorti) ou supprimée.

ALTER TABLE public.shop_setting ADD COLUMN IF NOT EXISTS online_payment boolean NOT NULL DEFAULT false;

-- « placed » : commande à payer à la remise, déjà transformée en vente.
ALTER TABLE public.web_order DROP CONSTRAINT IF EXISTS web_order_status_check;
ALTER TABLE public.web_order ADD CONSTRAINT web_order_status_check CHECK (status IN ('open', 'paid', 'expired', 'placed'));

-- Une vente « En attente » issue d'une commande se supprime (client qui se désiste) : la commande
-- garde sa trace, sans vente.
ALTER TABLE public.web_order DROP CONSTRAINT IF EXISTS web_order_sale_id_fkey;
ALTER TABLE public.web_order
  ADD CONSTRAINT web_order_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES public.sale (id) ON DELETE SET NULL;

-- Le site public lit aussi le mode de paiement (type de retour changé : DROP puis CREATE).
DROP FUNCTION IF EXISTS public.public_shop_settings(uuid);
CREATE FUNCTION public.public_shop_settings(p_preview uuid DEFAULT NULL)
RETURNS TABLE (open boolean, preview boolean, pickup_address text, delivery_fee numeric, free_delivery_from numeric,
               delivery_postcodes text[], online_payment boolean)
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
    s.delivery_postcodes,
    s.online_payment
  FROM shop_setting s;
$$;
REVOKE ALL ON FUNCTION public.public_shop_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_shop_settings(uuid) TO anon, authenticated, service_role;

-- Bouteilles réservées par lot : commandes dont le paiement en ligne est en cours, et ventes « En
-- attente » nées d'une commande (lignes de la vente, qui a pu être modifiée depuis).
CREATE OR REPLACE FUNCTION public.web_order_reserved()
RETURNS TABLE (lot_id uuid, quantity bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT r.lot_id, sum(r.quantity)
  FROM (
    SELECT (i ->> 'lot_id')::uuid AS lot_id, (i ->> 'quantity')::int AS quantity
    FROM web_order o, jsonb_array_elements(o.items) AS i
    WHERE o.status = 'open' AND o.expires_at > now()
    UNION ALL
    SELECT si.lot_id, si.quantity
    FROM web_order o
    JOIN sale s ON s.id = o.sale_id AND s.status = 'pending'
    JOIN sale_item si ON si.sale_id = s.id
    WHERE si.lot_id IS NOT NULL
  ) r
  GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION public.web_order_reserved() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_order_reserved() TO service_role;
-- Lignes d'une vente (jointure ci-dessus, lue à chaque disponibilité publique).
CREATE INDEX IF NOT EXISTS sale_item_sale_id_idx ON public.sale_item (sale_id);

-- ——— Commande → vente « En attente » (client trouvé ou créé, lignes, livraison) ———
-- Partagé par complete_web_order (payée chez Stripe) et create_web_order (à payer à la remise).
-- p_method : mode de paiement de la vente ('stripe'), NULL s'il sera choisi au paiement.
CREATE OR REPLACE FUNCTION public.create_web_order_sale(p_order_id uuid, p_method text)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  o web_order;
  v_customer uuid;
  v_sale uuid;
BEGIN
  SELECT * INTO o FROM web_order WHERE id = p_order_id;
  -- Un client existant (même email) garde ses coordonnées ; un nouveau reçoit l'adresse de livraison.
  v_customer := find_or_create_customer(o.first_name, o.last_name, o.email, o.phone, false);
  UPDATE customer SET
    address_line_1 = coalesce(address_line_1, o.address_line_1),
    zip_code = coalesce(zip_code, o.zip_code),
    city = coalesce(city, o.city)
  WHERE id = v_customer AND address_line_1 IS NULL;

  INSERT INTO sale (date, customer_id, status, total_price, note, payment_method)
  VALUES (
    brussels_today(), v_customer, 'pending', o.total,
    concat_ws(' · ',
      'Commande en ligne' || CASE WHEN o.preview THEN ' (aperçu)' ELSE '' END,
      CASE WHEN o.status = 'placed' THEN 'À payer à la remise' END,
      CASE WHEN o.fulfilment = 'delivery'
           THEN 'Livraison : ' || concat_ws(', ', o.address_line_1, concat_ws(' ', o.zip_code, o.city))
           ELSE 'Retrait' END,
      CASE WHEN o.phone IS NOT NULL THEN 'Tél. ' || o.phone END,
      o.note),
    p_method
  )
  RETURNING id INTO v_sale;

  INSERT INTO sale_item (sale_id, lot_id, quantity, price)
  SELECT v_sale, (i ->> 'lot_id')::uuid, (i ->> 'quantity')::int, (i ->> 'price')::numeric
  FROM jsonb_array_elements(o.items) AS i;
  IF o.delivery_fee > 0 THEN
    INSERT INTO sale_item (sale_id, lot_id, quantity, price, note) VALUES (v_sale, NULL, 1, o.delivery_fee, 'Livraison');
  END IF;

  UPDATE web_order SET sale_id = v_sale WHERE id = o.id;
  RETURN v_sale;
END;
$$;
REVOKE ALL ON FUNCTION public.create_web_order_sale(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_web_order_sale(uuid, text) TO service_role;

-- ——— Création d'une commande ———
-- Comme avant (20261214120000), plus p_order.payment : 'online' ou 'on_delivery', le mode que le
-- visiteur a vu dans le panier ; refusé s'il ne correspond plus au réglage. En ligne, la commande
-- réserve son stock 40 min le temps du paiement Stripe ; à la remise, elle devient tout de suite une
-- vente « En attente ». Renvoie {id, total, delivery_fee, items}.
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
  -- CASE entre parenthèses : sinon PL/pgSQL prendrait son THEN pour celui du IF.
  IF (p_order ->> 'payment') IS DISTINCT FROM (CASE WHEN s.online_payment THEN 'online' ELSE 'on_delivery' END) THEN
    RAISE EXCEPTION 'Le mode de paiement a changé : rechargez la page pour le voir.';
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

  INSERT INTO web_order (status, expires_at, items, fulfilment, delivery_fee, total, first_name, last_name, email, phone,
                         address_line_1, zip_code, city, note, preview)
  VALUES (
    CASE WHEN s.online_payment THEN 'open' ELSE 'placed' END,
    -- En ligne : plus long que la session Stripe (31 min), un paiement accepté a toujours son stock
    -- réservé. À la remise : sans objet (la vente réserve le stock).
    CASE WHEN s.online_payment THEN now() + interval '40 minutes' ELSE now() END,
    v_items, v_fulfilment, v_fee, v_total,
    trim(p_order ->> 'first_name'), trim(p_order ->> 'last_name'), lower(trim(p_order ->> 'email')),
    nullif(trim(coalesce(p_order ->> 'phone', '')), ''),
    CASE WHEN v_fulfilment = 'delivery' THEN nullif(trim(coalesce(p_order ->> 'address_line_1', '')), '') END,
    CASE WHEN v_fulfilment = 'delivery' THEN v_zip END,
    CASE WHEN v_fulfilment = 'delivery' THEN nullif(trim(coalesce(p_order ->> 'city', '')), '') END,
    nullif(trim(coalesce(p_order ->> 'note', '')), ''),
    NOT s.enabled
  )
  RETURNING id INTO v_id;

  IF NOT s.online_payment THEN
    PERFORM create_web_order_sale(v_id, NULL);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'total', v_total, 'delivery_fee', v_fee, 'items', v_items);
END;
$$;
REVOKE ALL ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) TO service_role;

-- ——— Commande payée (webhook Stripe) : la vente vient de create_web_order_sale, et le stock court tient
-- compte des réservations (une vente à payer à la remise a pu prendre les bouteilles d'une commande
-- expirée dont le paiement arrive quand même) ———
CREATE OR REPLACE FUNCTION public.complete_web_order(p_order_id uuid, p_amount_cents integer, p_reference text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  o web_order;
  v_outcome text;
  v_sale uuid;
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

  -- Pas encore de vente (« expired » : session expirée mais paiement arrivé quand même).
  IF o.status IN ('open', 'expired') THEN
    -- Comme create_web_order : les réservations ne bougent pas pendant le contrôle du stock.
    PERFORM pg_advisory_xact_lock(hashtext('web_order'));
    v_sale := create_web_order_sale(o.id, 'stripe');
    UPDATE web_order SET status = 'paid' WHERE id = o.id;

    -- Stock court : le stock ne couvre plus les réservations, dont celle de cette commande (sa vente
    -- « En attente », tout juste créée). Une commande expirée a pu laisser ses bouteilles à une autre.
    v_outcome := CASE
      WHEN round(o.total * 100) <> p_amount_cents THEN 'amount_mismatch'
      WHEN EXISTS (
        SELECT 1
        FROM jsonb_array_elements(o.items) AS i
        LEFT JOIN inventory inv ON inv.lot_id = (i ->> 'lot_id')::uuid
        LEFT JOIN web_order_reserved() r ON r.lot_id = (i ->> 'lot_id')::uuid
        WHERE coalesce(inv.quantity_on_hand, 0) < coalesce(r.quantity, 0)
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
