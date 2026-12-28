-- Réassort : la commande fournisseur créée n'a plus de note. « Réassort préparé depuis le tableau de bord »
-- s'imprimait sur le bon de commande envoyé au fournisseur. Les commandes déjà créées gardent la leur, que
-- le bon de commande n'imprime plus (src/lib/pdf/purchaseOrderPdf.ts).
-- Et des bouteilles offertes (ligne à 0 €) ne reçoivent plus le réassort : il fait sa propre ligne, à son prix.

CREATE OR REPLACE FUNCTION "public"."add_to_supplier_order"("p_supplier_id" "uuid", "p_lot_id" "uuid", "p_quantity" integer, "p_price" numeric) RETURNS TABLE("order_id" "uuid", "created" boolean)
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
#variable_conflict use_column
DECLARE
  v_order uuid;
  v_created boolean := false;
BEGIN
  PERFORM assert_admin();
  PERFORM pg_advisory_xact_lock(hashtext('order.reorder'), hashtext(p_supplier_id::text));

  SELECT o.id INTO v_order
  FROM "order" o
  WHERE o.supplier_id = p_supplier_id AND o.status = 'pending' AND o.transport_id IS NULL
  ORDER BY o.date DESC
  LIMIT 1
  FOR UPDATE;

  IF v_order IS NULL THEN
    INSERT INTO "order" (date, supplier_id, status, note, total_price)
    VALUES (brussels_today(), p_supplier_id, 'pending', NULL, 0)
    RETURNING id INTO v_order;
    v_created := true;
  END IF;

  UPDATE order_item SET quantity = quantity + p_quantity
  WHERE id = (
    SELECT oi.id FROM order_item oi
    WHERE oi.order_id = v_order AND oi.lot_id = p_lot_id AND (oi.price > 0 OR p_price = 0)
    ORDER BY oi.created_at
    LIMIT 1
  );
  IF NOT FOUND THEN
    INSERT INTO order_item (order_id, lot_id, quantity, price)
    VALUES (v_order, p_lot_id, p_quantity, p_price);
  END IF;

  RETURN QUERY SELECT v_order, v_created;
END;
$$;
