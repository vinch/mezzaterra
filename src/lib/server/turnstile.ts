import { TURNSTILE_SECRET_KEY } from "$app/env/private";

/**
 * Vérifie le jeton Cloudflare Turnstile (TURNSTILE_SECRET_KEY) ; toujours vrai si la clé n'est pas
 * définie (CAPTCHA désactivé). L'adresse du client est passée si l'adaptateur la connaît.
 */
export async function verifyTurnstile(token: string, getClientAddress: () => string): Promise<boolean> {
  const secret = TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  let ip = "";
  try {
    ip = getClientAddress();
  } catch {
    /* Adaptateur sans adresse client : Turnstile s'en passe. */
  }
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
  }).catch(() => null);
  if (!res?.ok) return false;
  const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
  return data?.success === true;
}
