<script lang="ts">
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { wishStockWarning, type WishRequest } from "#lib/wishes.ts";

  /**
   * Avant de créer la vente d'un « J'en veux » (Demandes, Piloter) : si le stock ne suffit pas, dit combien de
   * bouteilles manquent et demande s'il faut continuer. N'empêche jamais la vente.
   */
  let message = $state("");
  let answer: ((create: boolean) => void) | null = null;

  /** Vrai si la vente peut être créée : le stock suffit, ou on a choisi de la créer quand même. */
  export async function confirm(wish: WishRequest): Promise<boolean> {
    const warning = await wishStockWarning(wish);
    if (!warning) return true;
    /* Deux demandes cliquées coup sur coup : seule la dernière question reste, la première est annulée. */
    reply(false);
    return new Promise((resolve) => {
      answer = resolve;
      message = warning;
    });
  }

  /** Question en cours : le clavier est à elle. */
  export function asking(): boolean {
    return message !== "";
  }

  function reply(create: boolean) {
    message = "";
    answer?.(create);
    answer = null;
  }
</script>

<ConfirmDialog
  open={message !== ""}
  title="Créer la vente quand même ?"
  {message}
  confirmLabel="Oui, créer la vente"
  tone="primary"
  onconfirm={() => reply(true)}
  oncancel={() => reply(false)}
/>
