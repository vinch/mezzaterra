-- Notes de la soirée en direct : seulement sur un produit au déroulé de la dégustation. Un script pouvait
-- noter n'importe quel lot du catalogue.
-- L'email saisi reste libre : les invités n'ont pas de compte, et refuser une adresse inconnue perdrait les
-- notes de ceux qui viennent sans avoir réservé.
-- À appliquer avant de déployer le code ; l'ancien code marche avec.

ALTER POLICY "guests can rate live tastings" ON public.tasting_feedback
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tasting t
      WHERE t.id = tasting_id AND t.date BETWEEN current_date - 1 AND current_date + 1
    )
    AND EXISTS (
      SELECT 1 FROM public.tasting_lot tl
      WHERE tl.tasting_id = tasting_feedback.tasting_id AND tl.lot_id = tasting_feedback.lot_id
    )
  );
