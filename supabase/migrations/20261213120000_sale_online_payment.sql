-- Paiement en ligne d'une vente (Stripe), phase A de la vente en ligne.
-- L'admin envoie au client le lien /paiement/<payment_token> d'une vente « En attente » ou « Livrée » ;
-- le client paie chez Stripe, et le webhook (/api/stripe/webhook, clé service_role) enregistre le
-- paiement puis passe la vente à « Payée » par set_sale_status (stock sorti, numéro de facture).

-- ——— Le serveur (service_role) passe les contrôles admin ———
-- service_role contourne déjà la RLS et n'est utilisé que par le serveur (webhook Stripe) : il peut
-- appeler set_sale_status et assign_invoice_number comme un admin. current_user vaut le rôle de
-- l'appelant (fonctions SECURITY INVOKER) ; dans une fonction SECURITY DEFINER c'est son
-- propriétaire, qui retombe sur is_admin() : aucun autre rôle n'en profite.
CREATE OR REPLACE FUNCTION public.assert_admin()
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT (current_user = 'service_role' OR is_admin()) THEN
    RAISE EXCEPTION 'Accès réservé aux administrateurs' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- ——— Lien de paiement d'une vente ———
-- Jeton aléatoire (122 bits) : qui a le lien voit le détail de la vente et peut la payer, rien d'autre.
ALTER TABLE public.sale
  ADD COLUMN IF NOT EXISTS payment_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS sale_payment_token_key ON public.sale (payment_token);

-- ——— Paiements reçus ———
-- La table payment existait sans être utilisée : elle reçoit chaque paiement en ligne, avec la
-- référence Stripe (PaymentIntent) qui rend l'enregistrement idempotent (webhook rejoué).
ALTER TABLE public.payment ADD COLUMN IF NOT EXISTS reference text;
CREATE UNIQUE INDEX IF NOT EXISTS payment_reference_key ON public.payment (reference) WHERE reference IS NOT NULL;

ALTER TABLE public.payment ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment_admin_all" ON public.payment;
CREATE POLICY "payment_admin_all" ON public.payment
  FOR ALL TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

-- Résultat de l'enregistrement, gardé avec le paiement : un webhook rejoué retrouve le même.
ALTER TABLE public.payment ADD COLUMN IF NOT EXISTS outcome text;

-- Paiement Stripe confirmé (appelé par le webhook, une fois par paiement, éventuellement rejoué).
-- Renvoie {outcome, is_new} ; is_new est faux quand le paiement était déjà enregistré (webhook rejoué).
-- outcome :
--  - 'paid' : vente passée à « Payée » (stock sorti, facture numérotée) ;
--  - 'amount_mismatch' : montant différent du total de la vente (modifiée après l'ouverture du
--    paiement) : paiement enregistré, statut inchangé, à régler à la main ;
--  - 'already_settled' : vente déjà réglée (facture numérotée : payée, éventuellement livrée ensuite,
--    ou clôturée) ou annulée : paiement enregistré, à rembourser ;
--  - 'sale_missing' : vente supprimée entre-temps : rien d'enregistré, à rembourser.
-- Réservée au serveur (GRANT à service_role seulement, en fin de migration).
CREATE OR REPLACE FUNCTION public.record_stripe_payment(p_sale_id uuid, p_amount_cents integer, p_reference text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_total numeric;
  v_invoice text;
  v_outcome text;
BEGIN
  IF coalesce(trim(p_reference), '') = '' OR p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Paiement incomplet (référence ou montant manquant)';
  END IF;

  -- Verrou sur la vente : deux appels simultanés pour le même paiement passent l'un après l'autre.
  SELECT status, total_price, invoice_number INTO v_status, v_total, v_invoice FROM sale WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'sale_missing', 'is_new', true);
  END IF;
  SELECT outcome INTO v_outcome FROM payment WHERE reference = p_reference;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', v_outcome, 'is_new', false);
  END IF;

  -- Même règle que isPayableOnline (src/lib/sales.ts) : peut passer à « Payée », sans facture.
  v_outcome := CASE
    WHEN v_invoice IS NOT NULL OR v_status NOT IN ('pending', 'delivered') THEN 'already_settled'
    WHEN round(v_total * 100) <> p_amount_cents THEN 'amount_mismatch'
    ELSE 'paid'
  END;
  INSERT INTO payment (sale_id, amount, date, method, reference, outcome)
  VALUES (p_sale_id, p_amount_cents / 100.0, brussels_today(), 'stripe', p_reference, v_outcome);
  IF v_outcome = 'paid' THEN
    PERFORM set_sale_status(p_sale_id, 'paid', 'stripe');
  END IF;
  RETURN jsonb_build_object('outcome', v_outcome, 'is_new', true);
END;
$$;

REVOKE ALL ON FUNCTION public.record_stripe_payment(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_stripe_payment(uuid, integer, text) TO service_role;

-- Une vente qui a reçu un paiement ne se supprime plus (sa trace resterait sans vente, ou la
-- suppression échouerait sur la clé étrangère avec un message illisible).
CREATE OR REPLACE FUNCTION public.sale_delete_pending_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Seule une vente en attente se supprime : son stock n’est pas encore sorti.';
  END IF;
  IF EXISTS (SELECT 1 FROM payment WHERE sale_id = OLD.id) THEN
    RAISE EXCEPTION 'Cette vente a reçu un paiement en ligne : elle ne se supprime plus (remboursez-le depuis Stripe si besoin).';
  END IF;
  RETURN OLD;
END;
$$;

COMMENT ON COLUMN public.sale.payment_method IS 'liquide | virement | payconiq_pro | payconiq_perso | stripe';
