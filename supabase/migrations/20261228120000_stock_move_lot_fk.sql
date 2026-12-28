-- Un lot qui a des mouvements de stock ne se supprime plus : ils restaient sans lot, et leurs bouteilles
-- comptaient encore dans la vue inventory. Sans CASCADE : effacer un historique de stock n'est jamais
-- un effet de bord. La fiche du produit propose « Plus jamais disponible » à la place.
-- NOT VALID : les mouvements déjà orphelins restent tels quels (aucune donnée effacée). La clé vaut
-- tout de suite pour toute écriture à venir, suppression d'un lot comprise.
ALTER TABLE public.stock_move
  ADD CONSTRAINT stock_move_lot_id_fkey FOREIGN KEY (lot_id) REFERENCES public.lot (id) NOT VALID;

-- Supprimer un lot cherche ses mouvements.
CREATE INDEX IF NOT EXISTS stock_move_lot_id_idx ON public.stock_move (lot_id);
