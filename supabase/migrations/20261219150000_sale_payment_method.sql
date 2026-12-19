-- Mode de paiement modifiable tant que la vente n'est pas payée (« En attente » ou « Livrée ») :
-- le client peut finalement payer autrement que prévu. Une vente livrée n'est plus modifiable par
-- save_sale (stock sorti) : seul ce champ change ici. Payée ou clôturée, il est figé (facture).

CREATE OR REPLACE FUNCTION public.set_sale_payment_method(p_sale_id uuid, p_payment_method text)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  PERFORM assert_admin();

  SELECT status INTO v_status FROM sale WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vente introuvable';
  END IF;
  IF v_status NOT IN ('pending', 'delivered') THEN
    RAISE EXCEPTION 'Le mode de paiement ne change plus une fois la vente payée.';
  END IF;

  UPDATE sale SET payment_method = nullif(trim(p_payment_method), '') WHERE id = p_sale_id;
END;
$$;
