-- Stock réservé : toutes les ventes « En attente » comptent, celles saisies dans la gestion comprises
-- (avant, seules celles nées de la boutique : le site proposait des bouteilles déjà promises), et la
-- gestion lit ces réservations pour ne pas vendre deux fois les mêmes bouteilles. Le stock physique
-- (stock_move, vue inventory) et sa valeur ne changent pas.

-- Bouteilles réservées par lot : commandes dont le paiement en ligne est en cours, et lignes des ventes
-- « En attente ». p_except_sale : vente à ne pas compter (celle qu'on modifie). Nouvel argument : l'ancienne
-- signature est retirée ; public_lot_availability et create_web_order l'appellent sans argument.
DROP FUNCTION IF EXISTS public.web_order_reserved();
CREATE OR REPLACE FUNCTION public.web_order_reserved(p_except_sale uuid DEFAULT NULL)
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
    FROM sale s
    JOIN sale_item si ON si.sale_id = s.id
    WHERE s.status = 'pending' AND si.lot_id IS NOT NULL AND s.id IS DISTINCT FROM p_except_sale
  ) r
  GROUP BY 1;
$$;
REVOKE ALL ON FUNCTION public.web_order_reserved(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_order_reserved(uuid) TO service_role;

-- Les mêmes, pour la gestion (formulaire Ventes, assistant) : admins seulement.
CREATE OR REPLACE FUNCTION public.admin_lot_reservations(p_except_sale uuid DEFAULT NULL)
RETURNS TABLE (lot_id uuid, quantity bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM assert_admin();
  RETURN QUERY SELECT r.lot_id, r.quantity FROM web_order_reserved(p_except_sale) r;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_lot_reservations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_lot_reservations(uuid) TO authenticated;

-- ——— Commande payée (webhook Stripe) ———
-- Reprise de 20261219120000 ; seul le contrôle du stock change. Tant que la commande réservait encore ses
-- bouteilles, elles sont à ce client : une vente « En attente » saisie depuis dans la gestion ne la bloque
-- pas, il suffit que les bouteilles soient là. Réservation échue (session expirée, webhook en retard) :
-- comme avant, le stock doit couvrir toutes les réservations, dont la vente tout juste créée ici.
CREATE OR REPLACE FUNCTION public.complete_web_order(p_order_id uuid, p_amount_cents integer, p_reference text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  o web_order;
  v_outcome text;
  v_sale uuid;
  v_held boolean;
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
    v_held := o.status = 'open' AND o.expires_at > now();
    v_sale := create_web_order_sale(o.id, 'stripe');
    UPDATE web_order SET status = 'paid' WHERE id = o.id;

    v_outcome := CASE
      WHEN round(o.total * 100) <> p_amount_cents THEN 'amount_mismatch'
      WHEN EXISTS (
        SELECT 1
        FROM jsonb_array_elements(o.items) AS i
        LEFT JOIN inventory inv ON inv.lot_id = (i ->> 'lot_id')::uuid
        LEFT JOIN web_order_reserved() r ON r.lot_id = (i ->> 'lot_id')::uuid
        WHERE coalesce(inv.quantity_on_hand, 0)
              < CASE WHEN v_held THEN (i ->> 'quantity')::int ELSE coalesce(r.quantity, 0) END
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
