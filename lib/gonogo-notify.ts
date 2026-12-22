/**
 * Go / No go → Slack, one private message per step (lib/gonogo.ts):
 *   review  — creatives wait for the consultant     → the staff in charge of the client (ClientFollower)
 *   creator — the consultant gave feedback          → the person who put the creative there
 *   client  — the client answered                   → the staff in charge
 * Nobody is told about what they did themselves. A creative the consultant
 * validates sends nothing to its creator: it is on its way to the client.
 *
 * Grouped to avoid noise: sent once the author has been quiet for a while
 * (10 minutes for a client, 3 for the team), or after 30 / 10 minutes if they
 * never stop. Called every minute by the timer of the relay host
 * (deploy/impulsemotion-gonogo-notify.timer) through /api/cron/gonogo-notify.
 */

import { prisma } from "@/lib/prisma";
import { APP_URL_DEFAULT } from "@/lib/app-url";
import { VERDICT_LABEL, VERDICTS, isStaffRole, type Verdict } from "@/lib/gonogo";
import { SlackDmError, resolveSlackIdentity, sendSlackDm } from "@/lib/client-alerts/slack-dm";

export type Audience = "review" | "creator" | "client";
const MIN = 60_000;
/** Quiet time before sending, and the longest wait. */
export const DELAYS: Record<Audience, { quiet: number; max: number }> = {
  client: { quiet: 10 * MIN, max: 30 * MIN },
  review: { quiet: 3 * MIN, max: 10 * MIN },
  creator: { quiet: 3 * MIN, max: 10 * MIN },
};
/** Older than that, an answer is no longer news (service stopped for a day). */
const STALE_MS = 24 * 3_600_000;
const MAX_LINES = 10;

export type NotifyEvent = {
  id: string; dashboardId: string; itemId: string | null; userId: string; userName: string; userRole: string; internal: boolean;
  kind: string; verdict: string | null; comment: string; createdAt: Date;
  item: { title: string; code: string; deletedAt: Date | null; stage: string; internalVerdict: string | null; createdById: string } | null;
};

/** Who an event is for; null = nobody. */
export function audienceOf(e: Pick<NotifyEvent, "internal" | "userRole" | "kind" | "userId" | "item">): Audience | null {
  if (!e.internal) return !isStaffRole(e.userRole) && (e.kind === "verdict" || e.kind === "comment") ? "client" : null;
  if (e.kind === "created" || e.kind === "fixed") return "review";
  if (e.userId !== e.item?.createdById) return "creator";
  return e.kind === "comment" ? "review" : null;
}

/** The author stopped, or started long enough ago. */
export function isDue(audience: Audience, dates: Date[], now: number): boolean {
  const t = dates.map((d) => d.getTime());
  return t.length > 0 && (now - Math.max(...t) >= DELAYS[audience].quiet || now - Math.min(...t) >= DELAYS[audience].max);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (s: string, max: number) => { const c = [...s.replace(/\s+/g, " ").trim()]; return c.length > max ? `${c.slice(0, max - 1).join("")}…` : c.join(""); };
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Where things stand, not every click: the last verdict of each creative, and the comments. Null = nothing left to say. */
export function composeMessage(audience: Audience, client: string, dashboardId: string, events: NotifyEvent[]): string | null {
  const sorted = [...events].filter((e) => !e.item?.deletedAt).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const byItem = new Map<string, NotifyEvent[]>();
  for (const e of sorted) byItem.set(e.itemId ?? "", [...(byItem.get(e.itemId ?? "") ?? []), e]);

  const count: Record<Verdict, number> = { ok: 0, revoir: 0, non: 0 };
  let withdrawn = 0, comments = 0, waiting = 0;
  const lines: string[] = [];
  const people = new Set<string>();
  for (const [itemId, list] of byItem) {
    const it = list[0].item;
    const last = list.filter((e) => e.kind === "verdict").at(-1);
    const said = [...new Set(list.map((e) => e.comment.trim()).filter(Boolean))];
    let state = "";
    if (audience === "review") {
      const pending = it?.stage === "internal" && !it.internalVerdict;
      // Already dealt with, unless the creator answered something.
      if (!pending && !list.some((e) => e.kind === "comment")) continue;
      if (pending) waiting++;
      if (list.some((e) => e.kind === "fixed")) state = " : corrigée";
    } else {
      const verdict = VERDICTS.find((v) => v === last?.verdict) ?? null;
      // Validated by the consultant: it left for the client, nothing to correct.
      if (audience === "creator" && verdict === "ok") continue;
      if (!said.length && (!last || (audience === "creator" && !verdict))) continue;
      if (verdict) { count[verdict]++; state = ` : ${VERDICT_LABEL[verdict]}`; }
      else if (last) { withdrawn++; state = " : avis retiré"; }
    }
    comments += said.length;
    for (const e of list) if (e.userName && e.userName !== "—") people.add(e.userName);
    const title = itemId && it ? `*${esc(short(it.title, 80))}*${it.code ? ` (${esc(it.code)})` : ""}` : "*Commentaire général*";
    const quote = said.length ? `\n   ${said.slice(-3).map((c) => `« ${esc(short(c, 200))} »`).join(" ")}` : "";
    lines.push(`• ${title}${state}${quote}`);
  }
  if (!lines.length) return null;

  const by = people.size ? ` (${[...people].slice(0, 3).map(esc).join(", ")})` : "";
  const name = `*${esc(client)}*`;
  const intro = {
    review: waiting ? `${name} : ${plural(waiting, "créa à valider", "créas à valider")} avant envoi au client${by}` : `${name} : réponse à vos retours sur les créas${by}`,
    creator: `${name} : retours du consultant sur vos créas${by}`,
    client: `${name} a répondu sur ses créas Go / No go${by}`,
  }[audience];
  const sums = audience === "review" ? "" : [
    count.ok && plural(count.ok, "validée", "validées"),
    count.revoir && `${count.revoir} à revoir`,
    count.non && `${count.non} no go`,
    withdrawn && plural(withdrawn, "avis retiré", "avis retirés"),
    comments && plural(comments, "commentaire", "commentaires"),
  ].filter(Boolean).join(" · ");
  const more = lines.length > MAX_LINES ? `\n… et ${plural(lines.length - MAX_LINES, "autre créa", "autres créas")}` : "";
  // The link comes before the details: a long message is cut at the end.
  return `${intro}${sums ? `\n${sums}` : ""}\n<${APP_URL_DEFAULT}/go-no-go/${dashboardId}|Ouvrir le tableau>\n\n${lines.slice(0, MAX_LINES).join("\n")}${more}`;
}

const ITEM = { select: { title: true, code: true, deletedAt: true, stage: true, internalVerdict: true, createdById: true } } as const;
const STAFF = { role: { in: ["admin", "consultant"] } };
const PERSON = { id: true, name: true, email: true } as const;

export async function notifyGonogo(now = Date.now()) {
  const waiting: NotifyEvent[] = await prisma.creaReviewEvent.findMany({
    where: { notifiedAt: null, createdAt: { gte: new Date(now - STALE_MS) }, OR: [{ internal: true }, { userRole: { notIn: ["admin", "consultant"] } }] },
    include: { item: ITEM },
  });
  const groups = new Map<string, { audience: Audience; dashboardId: string; creatorId: string; events: NotifyEvent[] }>();
  for (const e of waiting) {
    const audience = audienceOf(e);
    if (!audience) continue;
    const creatorId = audience === "creator" ? e.item?.createdById ?? "" : "";
    const key = `${audience}|${e.dashboardId}|${creatorId}`;
    const g = groups.get(key) ?? { audience, dashboardId: e.dashboardId, creatorId, events: [] };
    g.events.push(e);
    groups.set(key, g);
  }
  const due = [...groups.values()].filter((g) => isDue(g.audience, g.events.map((e) => e.createdAt), now));

  let sent = 0;
  const failed: string[] = [];
  for (const g of due) {
    // Nobody in charge yet: kept (24 h) for the person who will be.
    if (g.audience !== "creator" && !(await prisma.clientFollower.count({ where: { dashboardId: g.dashboardId, user: STAFF } }))) continue;
    // Claimed first: two passes at once never send the same thing twice.
    const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "CreaReviewEvent" SET "notifiedAt" = ${new Date()}
      WHERE "id" = ANY(${g.events.map((e) => e.id)}) AND "notifiedAt" IS NULL
      RETURNING "id"`;
    const ids = claimed.map((c) => c.id);
    const events = g.events.filter((e) => ids.includes(e.id));
    if (!events.length) continue;
    // Until a message may have left, a failure puts them back for the next pass.
    let maySent = false;
    let retry = false;
    try {
      const dashboard = await prisma.dashboard.findUnique({
        where: { id: g.dashboardId },
        select: { name: true, followers: { where: { user: STAFF }, select: { user: { select: PERSON } } } },
      });
      const people = g.audience === "creator"
        ? await prisma.user.findMany({ where: { id: g.creatorId, ...STAFF }, select: PERSON })
        : (dashboard?.followers ?? []).map((f) => f.user);
      for (const p of dashboard ? people : []) {
        const text = composeMessage(g.audience, dashboard!.name, g.dashboardId, events.filter((e) => e.userId !== p.id));
        if (!text) continue;
        const label = `${dashboard!.name} → ${p.name ?? p.email ?? p.id}`;
        try {
          const slack = await resolveSlackIdentity(p.id);
          if (!slack.slackUserId) { failed.push(`${label} : inconnu de Slack`); continue; }
          await sendSlackDm(slack.slackUserId, text);
          maySent = true;
          sent++;
        } catch (e) {
          if (e instanceof SlackDmError && e.uncertain) maySent = true;
          else retry = true;
          failed.push(`${label} : ${e instanceof SlackDmError ? e.detail : e instanceof Error ? e.message : String(e)}`.slice(0, 200));
        }
      }
    } catch (e) {
      retry = true;
      failed.push(`${g.dashboardId} : ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
    }
    if (retry && !maySent) await prisma.creaReviewEvent.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: null } });
  }
  if (failed.length) console.warn("[gonogo-notify]", failed.join(" ; "));
  return { waiting: waiting.length, due: due.length, sent, failed };
}
