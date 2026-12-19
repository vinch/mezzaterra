-- Boutique en ligne : le paiement différé se dit « à la réception » partout (gestion, site, emails).
-- « Remise » désignait aussi la réduction d'une ligne de vente, dans le même écran que cette note.
-- create_web_order_sale reprise de 20261219120000 ; seul le texte de la note change.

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
      CASE WHEN o.status = 'placed' THEN 'À payer à la réception' END,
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

-- Notes des ventes déjà créées par la boutique, sauf celles déjà facturées : la facture imprime la
-- note, elle ne change pas une fois émise.
UPDATE public.sale
SET note = replace(note, 'À payer à la remise', 'À payer à la réception')
WHERE note LIKE '%À payer à la remise%'
  AND invoice_number IS NULL
  AND id IN (SELECT sale_id FROM public.web_order WHERE sale_id IS NOT NULL);
