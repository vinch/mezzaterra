import { readLocal, writeLocal } from "#lib/storage.ts";

/**
 * Envoi d'une campagne depuis le navigateur, lot par lot, sans jamais écrire deux fois à quelqu'un.
 *
 * Un carnet par message (gardé dans ce navigateur) retient qui l'a reçu et les lots restés sans
 * réponse, peut-être partis. Relancer saute les premiers et redemande les seconds avec la même clé :
 * Resend ne renvoie pas un lot qu'il a déjà pris. Le serveur, lui, écarte les désinscrits à chaque appel.
 */

type Group = { emails: string[]; reason: string };

/** Réponse de /api/campaign, adresse par adresse. */
export type CampaignAnswer = {
  served: string[];
  /** Rien n'est parti, pour une raison étrangère à l'adresse (quota, clé). */
  refused: Group[];
  /** Contenu refusé par Resend : dans un lot, une seule adresse suffit à le faire refuser entier. */
  invalid: Group[];
  /** Sans réponse claire : peut-être parti. */
  uncertain: Group[];
  unsubscribed: string[];
};

/** Lot demandé et pas encore réglé. `unit` : un email par appel, chaque adresse a sa propre clé. */
type Lot = { emails: string[]; unit: boolean; at: number };

export type CampaignLog = { key: string; at: number; served: string[]; lots: Lot[] };

export type CampaignMessage = { subject: string; text: string; withFlyer: boolean };

/** Corps d'un appel à /api/campaign ; `lot` seulement pour une relance (voir la route). */
export type CampaignRequest = { emails: string[]; lot?: string[]; unit: boolean };

/** Refus du serveur avant tout envoi (session expirée, objet vide…). */
export class NotSentError extends Error {}

const STORAGE_KEY = "mz-campaigns";
/** Au-delà, le carnet d'un message est oublié (il contient des adresses). */
const KEEP_MS = 30 * 86_400_000;
/** Resend oublie une clé après 24 h : passé ce délai, relancer un lot incertain ferait des doublons. */
const RETRY_MS = 23 * 3_600_000;
const LOT_SIZE = 100;
/** Un appel par email : petits lots, pour finir avant la durée maximale de la route. */
const UNIT_LOT_SIZE = 20;

export function campaignKey(m: CampaignMessage): string {
  return JSON.stringify([m.subject.trim(), m.text.trim(), m.withFlyer]);
}

export function readCampaignLog(key: string): CampaignLog {
  const logs = readLocal<CampaignLog[]>(STORAGE_KEY, []);
  return logs.find((l) => l.key === key) ?? { key, at: Date.now(), served: [], lots: [] };
}

function saveCampaignLog(log: CampaignLog) {
  const others = readLocal<CampaignLog[]>(STORAGE_KEY, []).filter((l) => l.key !== log.key && l.at > Date.now() - KEEP_MS);
  writeLocal(STORAGE_KEY, [...others, log]);
}

function lots(emails: string[], unit: boolean): Lot[] {
  const size = unit ? UNIT_LOT_SIZE : LOT_SIZE;
  const out: Lot[] = [];
  for (let i = 0; i < emails.length; i += size) out.push({ emails: emails.slice(i, i + size), unit, at: Date.now() });
  return out;
}

/** Ce que ferait un envoi à `audience` : lots à relancer puis nouveaux lots, et ceux qu'on laisse de côté. */
export function planCampaign(log: CampaignLog, audience: string[], unit: boolean) {
  const wanted = new Set(audience);
  const served = new Set(log.served);
  const pending = log.lots.map((lot) => ({ lot, retry: true, emails: lot.emails.filter((e) => wanted.has(e) && !served.has(e)) }));
  const retries = pending.filter((p) => p.emails.length && p.lot.at > Date.now() - RETRY_MS);
  const stuck = pending.filter((p) => p.lot.at <= Date.now() - RETRY_MS).flatMap((p) => p.emails);
  const known = new Set([...log.served, ...log.lots.flatMap((l) => l.emails)]);
  /* Triés : la même audience donne les mêmes lots, donc les mêmes clés, même sans carnet. */
  const fresh = lots(audience.filter((e) => !known.has(e)).sort(), unit);
  const steps = [...retries, ...fresh.map((lot) => ({ lot, retry: false, emails: lot.emails }))];
  return {
    steps,
    total: steps.reduce((n, s) => n + s.emails.length, 0),
    served: audience.filter((e) => served.has(e)).length,
    /** Peut-être servis, à relancer. */
    uncertain: retries.reduce((n, s) => n + s.emails.length, 0),
    /** Peut-être servis, il y a trop longtemps pour relancer sans risque de doublon. */
    stuck,
  };
}

/** Ajoute à `list` des adresses, regroupées par motif. */
function addGroups(list: Group[], groups: Group[]) {
  for (const g of groups) {
    const same = list.find((l) => l.reason === g.reason);
    if (same) same.emails.push(...g.emails);
    else list.push({ reason: g.reason, emails: [...g.emails] });
  }
}

export type CampaignReport = { sent: number; unsubscribed: string[]; failures: Group[]; uncertain: Group[] };

/**
 * Envoie à `audience` ce qu'il reste à envoyer. `post` fait l'appel à la route : il lève NotSentError si
 * rien n'a pu partir, toute autre erreur laisse le lot incertain ; dans les deux cas, l'envoi s'arrête là.
 */
export async function sendCampaign(
  log: CampaignLog,
  audience: string[],
  unit: boolean,
  post: (request: CampaignRequest) => Promise<CampaignAnswer>,
  onProgress: (report: CampaignReport) => void,
): Promise<void> {
  const report: CampaignReport = { sent: 0, unsubscribed: [], failures: [], uncertain: [] };
  const { steps } = planCampaign(log, audience, unit);
  for (let step = steps.shift(); step; step = steps.shift()) {
    const { lot, retry, emails } = step;
    const others = log.lots.filter((l) => l !== lot);
    /* Noté avant l'appel : une page fermée ou une réponse perdue laisse le lot « peut-être parti ». */
    log.lots = [...others, lot];
    log.at = Date.now();
    saveCampaignLog(log);
    try {
      const answer = await post({ emails, unit: lot.unit, ...(retry ? { lot: lot.emails } : {}) });
      const uncertain = answer.uncertain.flatMap((g) => g.emails);
      /* Un lot refusé pour son contenu n'est pas parti : chacun est renvoyé seul, la mauvaise adresse ne
         bloque plus les autres. */
      const alone = lot.unit ? [] : lots(answer.invalid.flatMap((g) => g.emails), true);
      steps.unshift(...alone.map((l) => ({ lot: l, retry: false, emails: l.emails })));
      /* Adresses du lot sans réponse, ou hors de l'audience du moment : le lot reste ouvert pour elles. */
      const open = alone.length ? [] : [...lot.emails.filter((e) => !emails.includes(e)), ...uncertain];
      /* La clé d'un lot vient de toutes ses adresses : on ne le raccourcit que s'il est unitaire. */
      log.lots = open.length ? [...others, { ...lot, emails: lot.unit ? open : lot.emails }] : others;
      log.served = [...log.served, ...answer.served];
      report.sent += answer.served.length;
      report.unsubscribed.push(...answer.unsubscribed);
      addGroups(report.failures, [...answer.refused, ...(lot.unit ? answer.invalid : [])]);
      addGroups(report.uncertain, answer.uncertain);
    } catch (e) {
      if (e instanceof NotSentError && !retry) log.lots = others;
      throw e;
    } finally {
      saveCampaignLog(log);
      onProgress(report);
    }
  }
}
