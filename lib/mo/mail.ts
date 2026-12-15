/**
 * A mail written by Mo, opened in the Gmail of the person who is connected:
 * the card carries the recipients, the subject and the text; its button opens
 * Gmail's own compose window, already filled. Nothing leaves from here: only
 * the person's click in Gmail sends. Client-safe, pure.
 */

import { isShareEmail } from "@/lib/mo/monthly-emails";

export const MAIL_TO_MAX = 20;
export const MAIL_BODY_MAX = 6000;
/** Beyond this, Gmail may refuse the address: the text is then pasted by the person (copied by the click). */
export const COMPOSE_URL_MAX = 7000;

export interface MoMailDraft { to: string[]; cc: string[]; subject: string; body: string }

/** Plain lines only (no control or direction characters that would show something else than what is sent). */
const clean = (v: unknown, max: number): string => (typeof v === "string" ? v : "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f​-‏‪-‮⁠-⁩﻿]/g, (c) => (c === "\t" ? " " : "")).trim().slice(0, max);

/** The draft, and the addresses that are not one (said back, never dropped in silence). */
export function sanitizeMail(raw: { to?: unknown; cc?: unknown; subject?: unknown; body?: unknown }): { mail: MoMailDraft; refused: string[] } {
  const refused: string[] = [];
  const seen = new Set<string>();
  const read = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : []).flatMap((x) => {
    const e = typeof x === "string" ? x.trim().toLowerCase() : "";
    if (!e || seen.has(e)) return [];
    if (!isShareEmail(e) || seen.size >= MAIL_TO_MAX) { refused.push(e.slice(0, 80)); return []; }
    seen.add(e);
    return [e];
  });
  const to = read(raw.to); const cc = read(raw.cc);
  return { mail: { to, cc, subject: clean(raw.subject, 200).replace(/\n+/g, " "), body: clean(raw.body, MAIL_BODY_MAX) }, refused };
}

export const isEmptyMail = (m: MoMailDraft): boolean => !m.to.length && !m.cc.length && !m.subject && !m.body;

const GMAIL = "https://mail.google.com/mail/";
/** The person's own mailbox: `authuser` picks their account when several are open in the browser. */
export const mailboxUrl = (email: string | null | undefined): string => (email ? `${GMAIL}?authuser=${encodeURIComponent(email)}` : GMAIL);

/** Gmail's compose window, filled. `pasteBody` = the text is too long for an address and must be pasted. */
export function composeUrl(m: MoMailDraft, email: string | null | undefined): { url: string; pasteBody: boolean } {
  const build = (body: string) => {
    const parts: Array<[string, string]> = [["authuser", email ?? ""], ["view", "cm"], ["fs", "1"], ["to", m.to.join(",")], ["cc", m.cc.join(",")], ["su", m.subject], ["body", body]];
    return `${GMAIL}?${parts.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
  };
  const url = build(m.body);
  return url.length <= COMPOSE_URL_MAX ? { url, pasteBody: false } : { url: build(""), pasteBody: true };
}

export const mailText = (m: MoMailDraft): string => [m.subject && `Objet : ${m.subject}`, m.body].filter(Boolean).join("\n\n");
