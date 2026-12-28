import type { Attachment } from "svelte/attachments";

/** `{@attach portal}` : rend l'élément dans <body> (jamais rogné par une modale ou un overflow). */
export function portal(node: HTMLElement) {
  document.body.appendChild(node);
  return () => node.remove();
}

/**
 * `{@attach dropdown(input)}` sur une liste de suggestions (`.ui-listbox`) : rendue dans <body>, placée sous le champ
 * `input` (au-dessus faute de place) et replacée au défilement ou au redimensionnement tant qu'elle est affichée.
 */
export function dropdown(input: HTMLElement): Attachment<HTMLElement> {
  return (node) => {
    document.body.appendChild(node);
    const place = () => {
      const r = input.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 4;
      const up = below < 160 && r.top > below;
      const maxH = Math.min(280, up ? r.top - 8 : below - 4);
      const edge = up ? `bottom:${window.innerHeight - r.top + 4}px` : `top:${r.bottom + 4}px`;
      node.style.cssText = `left:${r.left}px;width:${Math.max(r.width, 280)}px;${edge};max-height:${maxH}px;`;
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      node.remove();
    };
  };
}
