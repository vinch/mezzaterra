import { STOCK_REASONS } from "./stock";

/**
 * Serveur MCP de la gestion (« Assistant IA », Claude ou ChatGPT) : ce que le serveur
 * (src/lib/server/mcp/tools.ts) annonce à l'assistant et ce que la page /manage/assistant documente
 * viennent d'ici. Un outil ajouté ou modifié se décrit une seule fois, pour l'assistant (`description`)
 * et pour l'équipe (`summary`, `example`).
 */

/** Chemin du serveur, sur le domaine du site. */
export const MCP_PATH = "/api/mcp";

/** Délai pendant lequel un mouvement de stock saisi par erreur s'annule depuis Claude. */
export const UNDO_HOURS = 24;

/**
 * Une réponse perdue (réseau mobile) fait redicter ou relancer la même écriture : un mouvement ou une
 * vente identique enregistré depuis moins de ce délai est signalé au lieu d'être créé une seconde fois.
 */
export const REPEAT_MINUTES = 2;

/** Raisons qu'un admin saisit à la main : la sortie d'une vente vient de son passage à « Payée ». */
export const MANUAL_STOCK_REASONS = STOCK_REASONS.filter((r) => r.value !== "sale_out");

type ToolDoc = {
  title: string;
  /** Pour l'assistant : quand et comment appeler l'outil. */
  description: string;
  /** Pour l'équipe : ce que fait l'outil, en une phrase. */
  summary: string;
  /** Une phrase qu'on peut dire à l'assistant. */
  example: string;
  /** Lecture seule, écriture, ou écriture qui efface. */
  access: "read" | "write" | "delete";
};

export const MCP_TOOLS = {
  find_products: {
    title: "Chercher un produit",
    description:
      "Cherche les lots (un vin ou une huile, une année, un contenant) par producteur, cuvée, appellation, robe ou année. Donne pour chacun son prix, son stock et son lot_id. Passe seulement les mots utiles (« cerasuolo 2024 »). Plusieurs résultats proches : demande lequel avant d'écrire.",
    summary: "Retrouve un vin ou une huile (producteur, cuvée, appellation, robe, année) avec son prix et son stock, même mal prononcé.",
    example: "Combien il nous reste de Cerasuolo 2024 ?",
    access: "read",
  },
  record_stock_movement: {
    title: "Entrer ou sortir du stock",
    description: `Enregistre un mouvement de stock sur un lot : ${MANUAL_STOCK_REASONS.map((r) => `${r.value} (${r.label}, ${r.type === "in" ? "entrée" : "sortie"})`).join(", ")}. La quantité est un nombre de bouteilles positif, le sens vient de la raison. Les ventes ne passent pas par ici : leur stock sort quand elles sont payées.`,
    summary: `Sortie (${MANUAL_STOCK_REASONS.filter((r) => r.type === "out").map((r) => r.label.toLowerCase()).join(", ")}) ou entrée (achat) de bouteilles sur un lot. Une vente sort son stock d’elle-même quand elle est payée.`,
    example: "On a ouvert deux bouteilles de Pecorino Gioia del Sole à la dégustation.",
    access: "write",
  },
  undo_stock_movement: {
    title: "Annuler un mouvement de stock",
    description: `Supprime un mouvement saisi par erreur, dans les ${UNDO_HOURS} h qui suivent sa saisie. Pas les sorties de vente : on change alors le statut de la vente dans la gestion.`,
    summary: `Annule un mouvement saisi par erreur, dans les ${UNDO_HOURS} h. Au-delà, on corrige depuis la fiche de stock du lot.`,
    example: "Annule, je me suis trompé de vin.",
    access: "delete",
  },
  find_customers: {
    title: "Chercher un client",
    description:
      "Cherche les clients par nom, prénom, société, email, téléphone ou ville. Donne leur customer_id. Plusieurs résultats proches : demande lequel.",
    summary: "Retrouve un client par nom, société, email, téléphone ou ville.",
    example: "On a un client Decoene ?",
    access: "read",
  },
  create_customer: {
    title: "Créer un client",
    description:
      "Crée une fiche client. Refuse si un client a déjà le même email, le même téléphone ou le même nom, et les liste : demande alors s'il s'agit de lui, et ne repasse create_anyway à true que si l'admin confirme que c'est une autre personne.",
    summary: "Crée une fiche (prénom et nom obligatoires). Si quelqu’un lui ressemble déjà (nom, email, téléphone), l’assistant demande d’abord si c’est lui.",
    example: "Ajoute Marie Dupont, 0470 12 34 56, elle habite à Soignies.",
    access: "write",
  },
  create_sale: {
    title: "Créer une vente",
    description:
      "Crée une vente « En attente » pour un client, au prix catalogue sauf prix précisé, dans la limite du stock de chaque lot. Elle est rattachée à la dégustation du jour s'il n'y en a qu'une. Le stock sort et la facture est numérotée quand la vente passe à « Payée », dans la gestion.",
    summary: "Crée une vente « En attente » au prix catalogue (ou au prix dit), dans la limite du stock, rattachée à la dégustation du jour s’il n’y en a qu’une. On la passe à « Payée » dans Ventes : le stock sort et la facture est numérotée.",
    example: "Vends six Montepulciano Arabona 2023 à Marie Dupont, elle paie en liquide.",
    access: "write",
  },
} as const satisfies Record<string, ToolDoc>;

export type McpToolName = keyof typeof MCP_TOOLS;
