-- Boutique en ligne : une commande renvoyée après une réponse perdue ne se fait plus deux fois, le client
-- paie le total qu'il a vu, et l'alerte d'un paiement Stripe est suivie jusqu'à son envoi.

-- Tentative de commande : identifiant tiré par le panier. NULL : panier d'une ancienne version.
ALTER TABLE public.web_order ADD COLUMN IF NOT EXISTS attempt_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS web_order_attempt_id_key ON public.web_order (attempt_id);

-- Alerte email d'un paiement en ligne partie : le webhook la renvoie tant que cette date manque.
ALTER TABLE public.payment ADD COLUMN IF NOT EXISTS alerted_at timestamptz;

-- ——— Création d'une commande ———
-- Reprise de 20261219120000, avec deux clés facultatives de plus dans p_order :
--  - attempt_id : la même tentative rend la commande déjà créée au lieu d'en faire une autre, sauf
--    expirée (refus : elle ne se rouvre pas) ; déjà payée, elle est rendue telle quelle ;
--  - total_cents : total affiché au client ; refusé s'il a changé entre-temps (prix, livraison).
-- Renvoie la ligne entière, au serveur seulement.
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
  v_attempt uuid := nullif(p_order ->> 'attempt_id', '')::uuid;
  v_expected numeric := (p_order ->> 'total_cents')::numeric;
  o web_order;
BEGIN
  -- Une commande à la fois : deux paniers ne réservent pas les mêmes dernières bouteilles, et un nouvel
  -- essai voit la commande du premier.
  PERFORM pg_advisory_xact_lock(hashtext('web_order'));

  SELECT * INTO o FROM web_order WHERE attempt_id = v_attempt;
  IF FOUND THEN
    IF o.status = 'expired' THEN
      RAISE EXCEPTION 'Votre commande précédente a expiré sans paiement : validez de nouveau votre panier.';
    END IF;
    RETURN to_jsonb(o);
  END IF;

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
  IF v_expected <> round(v_total * 100) THEN
    RAISE EXCEPTION 'Le total de votre commande est maintenant de % € : vérifiez votre panier, puis validez de nouveau.',
      replace(to_char(v_total, 'FM9999990.00'), '.', ',');
  END IF;

  INSERT INTO web_order (status, expires_at, items, fulfilment, delivery_fee, total, first_name, last_name, email, phone,
                         address_line_1, zip_code, city, note, preview, attempt_id)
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
    NOT s.enabled, v_attempt
  )
  RETURNING * INTO o;

  IF NOT s.online_payment THEN
    PERFORM create_web_order_sale(o.id, NULL);
  END IF;

  RETURN to_jsonb(o);
END;
$$;
REVOKE ALL ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_web_order(jsonb, jsonb, uuid) TO service_role;
