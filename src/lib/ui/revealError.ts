import { tick } from "svelte";

/**
 * Amène à l'écran le message d'erreur affiché en haut d'un formulaire : sur téléphone, il est souvent hors de
 * vue quand on touche « Enregistrer », et le bouton semble ne rien faire. Sans effet s'il est visible ou absent.
 */
export async function revealError(formId: string): Promise<void> {
  await tick();
  document.querySelector(`#${formId} .error-message`)?.scrollIntoView({ block: "nearest" });
}
