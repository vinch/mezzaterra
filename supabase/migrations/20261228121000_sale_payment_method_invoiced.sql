-- Une vente payée puis « Livrée » garde sa facture numérotée : son mode de paiement ne change plus
-- (set_sale_payment_method ne regardait que le statut, et la facture se réimprimait autrement).

CREATE OR REPLACE FUNCTION public.set_sale_payment_method(p_sale_id uuid, p_payment_method text)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_invoice text;
BEGIN
  PERFORM assert_admin();

  SELECT status, invoice_number INTO v_status, v_invoice FROM sale WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vente introuvable';
  END IF;
  IF v_status NOT IN ('pending', 'delivered') OR v_invoice IS NOT NULL THEN
    RAISE EXCEPTION 'Le mode de paiement ne change plus une fois la vente payée.';
  END IF;

  UPDATE sale SET payment_method = nullif(trim(p_payment_method), '') WHERE id = p_sale_id;
END;
$$;
