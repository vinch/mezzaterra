import { readLocal, writeLocal } from "#lib/storage.ts";

/**
 * Envoi d'une campagne depuis le navigateur, un email par appel à Resend, sans jamais écrire deux fois
 * à quelqu'un.
 *
 * Chaque email a sa clé (message et adresse, voir /api/campaign) : Resend ne renvoie pas, pendant 24 h,
 * un email qu'il a déjà pris. En plus, un carnet par message, gardé dans ce navigateur, retient qui l'a
 * reçu et qui l'a peut-être reçu (pas de réponse). Le serveur écarte les désinscrits à chaque appel.
 */

type Group = { emails: string[]; reason: string };

/** Réponse de /api/campaign, adresse par adresse. */
export type CampaignAnswer = {
  served: string[];
  /** Email refusé pour son contenu (mauvaise adresse) : il n'est jamais parti. */
  invalid: Group[];
  /** Refusé pour une autre raison (quota, clé) : pas parti cette fois-ci. */
  refused: Group[];
  /** Pas de réponse claire : peut-être parti. */
  uncertain: Group[];
  unsubscribed: string[];
  /** Resend refuse tout ou ne répond plus : arrêt en route, les adresses absentes n'ont pas été tentées. */
  stopped: boolean;
};

/** `pending` : adresses sans réponse claire, avec l'heure du premier essai. */
export type CampaignLog = { key: string; at: number; served: string[]; pending: Record<string, number> };

/** `flyer` : ce que montre le visuel joint (date, heure, prix), vide sans visuel. */
export type CampaignMessage = { subject: string; text: string; flyer: string };

/** Refus du serveur avant tout envoi (session expirée, objet vide…). */
export class NotSentError extends Error {}

/** Adresses par appel à la route : assez peu pour finir avant sa durée maximale. */
export const CAMPAIGN_LOT = 20;

const STORAGE_KEY = "mz-campaigns";
/** Au-delà, le carnet d'un message est oublié (il contient des adresses). */
const KEEP_MS = 30 * 86_400_000;
/** Resend oublie une clé après 24 h : passé ce délai, relancer un envoi incertain ferait un doublon. */
const RETRY_MS = 23 * 3_600_000;

export function campaignKey(m: CampaignMessage): string {
  return JSON.stringify([m.subject.trim(), m.text.trim(), m.flyer]);
}

function readLogs(): CampaignLog[] {
  return readLocal<CampaignLog[]>(STORAGE_KEY, []).filter((l) => l.at > Date.now() - KEEP_MS);
}

export function readCampaignLog(key: string): CampaignLog {
  return readLogs().find((l) => l.key === key) ?? { key, at: Date.now(), served: [], pending: {} };
}

function saveCampaignLog(log: CampaignLog) {
  writeLocal(STORAGE_KEY, [...readLogs().filter((l) => l.key !== log.key), log]);
}

/** Ce que ferait un envoi à `audience`, et ceux qu'il laisse de côté. */
export function planCampaign(log: CampaignLog, audience: string[]) {
  const served = new Set(log.served);
  const left = audience.filter((e) => !served.has(e));
  /** Peut-être servis, il y a trop longtemps pour relancer sans risque de doublon. */
  const stuck = left.filter((e) => log.pending[e] <= Date.now() - RETRY_MS);
  const toSend = left.filter((e) => !stuck.includes(e));
  return {
    toSend,
    stuck,
    served: audience.length - left.length,
    /** Peut-être servis, relancés sans risque. */
    uncertain: toSend.filter((e) => e in log.pending).length,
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

export type CampaignReport = { sent: number; unsubscribed: string[]; failures: Group[]; uncertain: Group[]; stopped: boolean };

/**
 * Envoie à `audience` ce qu'il reste à envoyer. `post` fait l'appel à la route : il lève NotSentError si
 * rien n'a pu partir, toute autre erreur laisse ses adresses incertaines ; dans les deux cas, l'envoi
 * s'arrête là.
 */
export async function sendCampaign(
  log: CampaignLog,
  audience: string[],
  post: (emails: string[]) => Promise<CampaignAnswer>,
  onProgress: (report: CampaignReport) => void,
): Promise<void> {
  const report: CampaignReport = { sent: 0, unsubscribed: [], failures: [], uncertain: [], stopped: false };
  const { toSend } = planCampaign(log, audience);
  for (let i = 0; i < toSend.length && !report.stopped; i += CAMPAIGN_LOT) {
    const emails = toSend.slice(i, i + CAMPAIGN_LOT);
    const firstTry = emails.filter((e) => !(e in log.pending));
    const settle = (settled: string[]) => {
      for (const e of settled) delete log.pending[e];
    };
    /* Noté avant l'appel : une page fermée ou une réponse perdue les laisse « peut-être servis ». */
    log.at = Date.now();
    for (const e of firstTry) log.pending[e] = log.at;
    saveCampaignLog(log);
    try {
      const answer = await post(emails);
      const uncertain = new Set(answer.uncertain.flatMap((g) => g.emails));
      /* Un quota ou une désinscription d'aujourd'hui ne dit rien d'un essai précédent resté sans réponse. */
      settle([...answer.served, ...answer.invalid.flatMap((g) => g.emails), ...firstTry.filter((e) => !uncertain.has(e))]);
      log.served.push(...answer.served);
      report.stopped = answer.stopped;
      report.sent += answer.served.length;
      report.unsubscribed.push(...answer.unsubscribed);
      addGroups(report.failures, [...answer.invalid, ...answer.refused]);
      addGroups(report.uncertain, answer.uncertain);
    } catch (e) {
      if (e instanceof NotSentError) settle(firstTry);
      throw e;
    } finally {
      saveCampaignLog(log);
      onProgress(report);
    }
  }
}
