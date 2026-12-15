/**
 * The addresses a monthly is shared with: read from a sentence (typed or
 * dictated), cleaned, and told apart — the agency or outside. Client-safe,
 * pure: the panel and the server read an address the same way.
 */

import { isAgencyEmail } from "@/lib/routines/client-selection";

export const SHARE_MAX = 10;
/** One plain address. No display name, no second « @ »: what is shown is what is given. (Same rule on the relay, server/drive-direct.mjs.) */
const EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
export const isShareEmail = (v: string): boolean => v.length <= 200 && EMAIL_RE.test(v);

export function sanitizeShareEmails(raw: unknown, max = SHARE_MAX): string[] {
  const list = (Array.isArray(raw) ? raw : []).map((v) => (typeof v === "string" ? v.trim().toLowerCase() : "")).filter(isShareEmail);
  return [...new Set(list)].slice(0, max);
}

/** Addresses said or typed in a sentence: « claire@naturalia.fr », « claire arobase naturalia point fr ». */
export function emailsIn(text: string): string[] {
  const t = text.toLowerCase()
    .replace(/\s*\b(?:arobase|arobas|at)\b\s*(?=[a-z0-9-]+\s*(?:\.|point|dot)\s*[a-z])/g, "@")
    .replace(/(@[a-z0-9-]+(?:\.[a-z0-9-]+)*)\s*(?:\bpoint\b|\bdot\b|\.)\s*(?=[a-z]{2,24}\b)/g, "$1.")
    // « claire point martin@… » : the dots before the @ are said too.
    .replace(/([a-z0-9]+)\s+point\s+(?=[a-z0-9._-]+@)/g, "$1.");
  return sanitizeShareEmails(t.match(/[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+[a-z0-9]/g) ?? []);
}

export const domainOf = (email: string): string => email.split("@").pop() ?? "";
/** The agency's own people, and everybody else. */
export function splitByAgency(emails: string[]): { internal: string[]; external: string[] } {
  return { internal: emails.filter(isAgencyEmail), external: emails.filter((e) => !isAgencyEmail(e)) };
}
