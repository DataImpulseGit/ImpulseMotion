/**
 * Monthly budget of a client exceeded — a private Slack message to each staff
 * member chosen for that client (BudgetAlert). Any staff member chooses.
 *
 * Budget: the agency's Google Sheet, month by month (lib/cockpit/sheet.ts).
 * Accounts: the ones the cockpit attaches to that client (CockpitAccount).
 * Spend: read live from the 1st of the month to today for the message; the
 * page shows the last cockpit snapshot (closed days), which costs nothing.
 *
 * Only platforms with a budget AND an attached account are compared, on both
 * sides, like the cockpit. An account that cannot be read stops the check of
 * its client until the next pass: never a message on a partial total.
 * One message per person, client and month; again only if the budget was
 * raised in the sheet and exceeded again.
 */

import { prisma } from "@/lib/prisma";
import { APP_URL_DEFAULT } from "@/lib/app-url";
import { addDays, todayIn } from "@/lib/date-ranges";
import { COCKPIT_PLATFORMS, PLATFORM_SHORT, asPlatform, type CockpitPlatform } from "@/lib/cockpit/engine";
import { fetchBudgetSheet, sheetClients, type SheetClient } from "@/lib/cockpit/sheet";
import { googleSeries, metaSeries, tiktokSeries } from "@/lib/cockpit/fetch";
import { loadFx } from "@/lib/cockpit/fx";
import { COCKPIT_TZ } from "@/lib/cockpit/weeks";
import { pickPeriod } from "@/lib/cockpit/view";
import type { CockpitData } from "@/lib/cockpit/build";
import { cached } from "@/lib/kpi-cache";
import { platformAccountInScope, type AccountScope } from "@/lib/scope";
import { SlackDmError, resolveSlackIdentity, sendSlackDm } from "@/lib/client-alerts/slack-dm";

/** spend null = not read. */
export interface AccountSpend { plat: CockpitPlatform; accountId: string; name: string; currency: string | null; spend: number | null }

export interface BudgetStatus {
  currency: string | null;
  /** budget and spend of the compared platforms, in the sheet's currency */
  budget: number;
  spent: number;
  over: boolean;
  /** false: nothing to compare, or an account was not read */
  complete: boolean;
  platforms: Array<{ plat: CockpitPlatform; budget: number; spent: number }>;
  /** budgeted in the sheet, no account attached: left out on both sides */
  withoutAccount: CockpitPlatform[];
}

export function budgetStatus(client: Pick<SheetClient, "budget" | "currency">, accounts: AccountSpend[], rates: Record<string, number>): BudgetStatus {
  const platforms: BudgetStatus["platforms"] = [];
  const withoutAccount: CockpitPlatform[] = [];
  let complete = true;
  for (const plat of COCKPIT_PLATFORMS) {
    const budget = client.budget[plat];
    if (!budget || budget <= 0) continue;
    const mine = accounts.filter((a) => a.plat === plat);
    if (!mine.length) { withoutAccount.push(plat); continue; }
    let spent = 0;
    for (const a of mine) {
      if (a.spend === null) { complete = false; continue; }
      const from = a.currency, to = client.currency;
      if (a.spend === 0 || !from || !to || from === to) { spent += a.spend; continue; }
      if (rates[from] && rates[to]) spent += (a.spend * rates[from]) / rates[to];
      else complete = false;
    }
    platforms.push({ plat, budget, spent });
  }
  const sum = (k: "budget" | "spent") => platforms.reduce((s, p) => s + p[k], 0);
  const budget = sum("budget"), spent = sum("spent");
  if (!platforms.length) complete = false;
  return { currency: client.currency, budget, spent, over: complete && spent > budget, complete, platforms, withoutAccount };
}

/** First words that are no brand: the sheet groups lines by first word, so these mix different clients (« France Montgolfière », « France Emploi Domicile »). */
const NOT_A_BRAND = new Set(["france"]);

export interface AlertLimit { level: "blocked" | "waiting" | "partial"; reason: string }

/** Why the alert of a client cannot work, or only covers a part; null = nothing to say. */
export function alertLimit(client: Pick<SheetClient, "key" | "sheetNames" | "otherPlatforms">, status: BudgetStatus): AlertLimit | null {
  if (NOT_A_BRAND.has(client.key) && client.sheetNames.length > 1) {
    return { level: "blocked", reason: `Clients différents confondus : ${client.sheetNames.join(", ")}. Le budget serait comparé aux mauvais comptes` };
  }
  const missing = status.withoutAccount.map((p) => PLATFORM_SHORT[p]);
  if (!status.platforms.length) {
    if (missing.length) return { level: "blocked", reason: `Budget ${missing.join(" et ")} rempli, mais aucun compte publicitaire relié` };
    return { level: "waiting", reason: "Budget du mois non rempli dans la feuille. (les comptes doivent aussi être reliés)" };
  }
  const parts = [
    ...(missing.length ? [`${missing.join(", ")} (aucun compte relié)`] : []),
    ...(client.otherPlatforms.length ? [`${client.otherPlatforms.join(", ")} (plateforme non lue)`] : []),
  ];
  return parts.length ? { level: "partial", reason: `Non compté dans l'alerte : ${parts.join(", ")}` } : null;
}

/** The month of the last closed day: on the 1st, the month that just ended is checked one last time. */
export function budgetMonth(now = new Date()): { key: string; range: { since: string; until: string } } {
  const today = todayIn(COCKPIT_TZ, now);
  const yesterday = addDays(today, -1);
  const key = yesterday.slice(0, 7);
  return { key, range: { since: `${key}-01`, until: today.startsWith(key) ? today : yesterday } };
}

const money = (n: number, ccy: string | null): string => {
  const v = Math.round(n);
  try {
    return new Intl.NumberFormat("fr-FR", ccy ? { style: "currency", currency: ccy, maximumFractionDigits: 0 } : {}).format(v).replace(/[\u202f\u00a0]/g, " ");
  } catch { return `${v} ${ccy ?? ""}`.trim(); }
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const monthLabel = (key: string): string =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });

export function composeBudgetMessage(name: string, month: string, s: BudgetStatus): string {
  const m = (n: number) => money(n, s.currency);
  return [
    `:rotating_light: *${esc(name)}* : budget de ${monthLabel(month)} dépassé`,
    `${m(s.spent)} dépensés pour ${m(s.budget)} prévus (+${m(s.spent - s.budget)}, ${Math.round((s.spent / s.budget) * 100)} % du budget)`,
    ...s.platforms.map((p) => `• ${PLATFORM_SHORT[p.plat]} : ${m(p.spent)} sur ${m(p.budget)}`),
    ...(s.withoutAccount.length ? [`_Non compté, aucun compte relié : ${s.withoutAccount.map((p) => PLATFORM_SHORT[p]).join(", ")}_`] : []),
    `<${APP_URL_DEFAULT}/portfolio/budgets|Voir les budgets>`,
  ].join("\n");
}

// ── What the pages show ──────────────────────────────────────────────────────

export interface BudgetRow {
  key: string;
  name: string;
  /** names of the sheet lines added together */
  sheetNames: string[];
  /** ids of the people who get the message */
  recipients: string[];
  /** null when no budget can be compared this month */
  status: BudgetStatus | null;
  limit: AlertLimit | null;
  accounts: Array<{ plat: CockpitPlatform; name: string }>;
}
/** slackUnknown: Slack was asked and knows nobody with this address. */
export interface BudgetPerson { id: string; name: string; slackUnknown: boolean }
export interface BudgetView { month: string; monthLabel: string; asOf: string | null; me: string; people: BudgetPerson[]; rows: BudgetRow[] }

const STAFF = { role: { in: ["admin", "consultant"] } };

const sheetCached = (refresh = false) => cached("budget-alerts:sheet", fetchBudgetSheet, { ttlMs: 10 * 60_000, refresh });
const plain = (id: string) => id.replace(/^act_/, "").replace(/-/g, "");

export async function loadBudgetView(userId: string, scope: AccountScope, dashboardId?: string): Promise<BudgetView> {
  const { key: month } = budgetMonth();
  const [lines, accounts, overrides, chosen, staff, snapshot, fx, dashboard] = await Promise.all([
    sheetCached(),
    prisma.cockpitAccount.findMany({ where: { enabled: true } }),
    prisma.cockpitClient.findMany(),
    prisma.budgetAlert.findMany({ where: { user: STAFF }, orderBy: { createdAt: "asc" }, select: { clientKey: true, userId: true } }),
    prisma.user.findMany({ where: STAFF, orderBy: { name: "asc" }, select: { id: true, name: true, email: true, slackUserId: true, slackCheckedAt: true } }),
    prisma.cockpitSnapshot.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true, dataJson: true } }),
    loadFx(),
    dashboardId ? prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { metaAccountId: true, googleCustomerId: true } }) : null,
  ]);

  // Spend of the month so far, account by account, from the last build.
  const spend = new Map<string, { spend: number | null; currency: string | null }>();
  let asOf: string | null = null;
  let read = new Set<string>();
  try {
    const data = snapshot ? (JSON.parse(snapshot.dataJson) as CockpitData) : null;
    if (snapshot && data?.month === month && data.views?.month) {
      asOf = snapshot.createdAt.toISOString();
      const clients = pickPeriod(data, "month").clients;
      // « unmatched » = accounts that spent nothing (or none at all).
      read = new Set([...clients, ...data.unmatched].map((c) => c.key));
      for (const c of clients) for (const p of Object.values(c.platforms)) spend.set(`${p.plat}:${p.accountId}`, { spend: p.err ? null : p.spend, currency: p.ccy });
    }
  } catch { /* unreadable snapshot: budgets are shown without the spend */ }

  const override = new Map(overrides.map((o) => [o.key, o]));
  let only: string | null = null;
  if (dashboardId) {
    const ids = [["meta", dashboard?.metaAccountId], ["google", dashboard?.googleCustomerId]] as const;
    only = ids.map(([plat, id]) => id && accounts.find((a) => a.platform === plat && plain(a.accountId) === plain(id))?.clientKey).find(Boolean) || "";
  }

  const rows: BudgetRow[] = [];
  for (const c of sheetClients(lines, month)) {
    if (override.get(c.key)?.hidden || (only !== null && c.key !== only)) continue;
    const own = accounts.filter((a) => a.clientKey === c.key && asPlatform(a.platform));
    if (!("all" in scope && scope.all) && !own.some((a) => platformAccountInScope(scope, a.platform, a.accountId))) continue;
    // An account the build read and left out has spent nothing.
    const spends = own.map((a): AccountSpend => {
      const s = spend.get(`${a.platform}:${a.accountId}`);
      return { plat: asPlatform(a.platform)!, accountId: a.accountId, name: a.name, currency: s?.currency ?? a.currency ?? c.currency, spend: s ? s.spend : read.has(c.key) ? 0 : null };
    });
    const status = budgetStatus(c, spends, fx.rates);
    rows.push({
      key: c.key, name: override.get(c.key)?.name ?? c.name, sheetNames: c.sheetNames, recipients: chosen.filter((r) => r.clientKey === c.key).map((r) => r.userId),
      status: status.platforms.length || status.withoutAccount.length ? status : null,
      limit: alertLimit(c, status),
      accounts: own.map((a) => ({ plat: asPlatform(a.platform)!, name: a.name })),
    });
  }
  const people = staff.map((p) => ({ id: p.id, name: p.name?.trim() || p.email || "—", slackUnknown: !p.slackUserId && !!p.slackCheckedAt }));
  return { month, monthLabel: monthLabel(month), asOf, me: userId, people, rows };
}

export async function setBudgetAlert(userId: string, clientKey: string, enabled: boolean): Promise<void> {
  if (!enabled) { await prisma.budgetAlert.deleteMany({ where: { userId, clientKey } }); return; }
  await prisma.budgetAlert.upsert({ where: { userId_clientKey: { userId, clientKey } }, create: { userId, clientKey }, update: {} });
}

// ── The check ────────────────────────────────────────────────────────────────

async function readSpend(a: { platform: string; accountId: string; name: string; currency: string | null }, plat: CockpitPlatform, fallbackCcy: string | null, range: { since: string; until: string }): Promise<AccountSpend> {
  const base = { plat, accountId: a.accountId, name: a.name };
  try {
    const s = plat === "meta" ? await metaSeries(a.accountId, range, { mode: "roas", refresh: true })
      : plat === "google" ? await googleSeries(a.accountId, range, { refresh: true })
      : await tiktokSeries(a.accountId, range, { mode: "roas", refresh: true });
    return { ...base, currency: s.currency ?? a.currency ?? fallbackCcy, spend: s.days.reduce((t, d) => t + d.spend, 0) };
  } catch (e) {
    console.warn(`[budget-alerts] ${plat} ${a.name} non lu :`, e instanceof Error ? e.message : e);
    return { ...base, currency: a.currency, spend: null };
  }
}

/** Already told this month, and the budget was not raised since. */
export function alreadyTold(sub: { sentMonth: string | null; sentBudget: number | null }, month: string, budget: number): boolean {
  return sub.sentMonth === month && budget <= (sub.sentBudget ?? 0);
}

export async function runBudgetAlerts(opts: { now?: Date; dryRun?: boolean; clientKeys?: string[]; deadline?: number } = {}) {
  const { key: month, range } = budgetMonth(opts.now);
  // A dry run names its clients, whoever asked for them: nothing is read from nor written to the alerts.
  const subs = opts.dryRun ? [] : await prisma.budgetAlert.findMany({ where: { user: STAFF } });
  const keys = opts.dryRun ? opts.clientKeys ?? [] : [...new Set(subs.map((s) => s.clientKey))];
  const out = { month, checked: 0, over: [] as string[], sent: 0, skipped: [] as string[], failed: [] as string[], messages: [] as string[] };
  if (!keys.length) return out;

  const [lines, fx, accounts, overrides] = await Promise.all([
    sheetCached(true), loadFx(),
    prisma.cockpitAccount.findMany({ where: { enabled: true, clientKey: { in: keys } } }),
    prisma.cockpitClient.findMany({ where: { key: { in: keys } } }),
  ]);
  for (const client of sheetClients(lines, month)) {
    if (!keys.includes(client.key)) continue;
    const name = overrides.find((o) => o.key === client.key)?.name ?? client.name;
    if (opts.deadline && Date.now() > opts.deadline) { out.skipped.push(`${name} : temps écoulé`); continue; }
    const own = accounts.filter((a) => a.clientKey === client.key).flatMap((a) => {
      const plat = asPlatform(a.platform);
      return plat && client.budget[plat] ? [{ a, plat }] : [];
    });
    if (!own.length) { out.skipped.push(`${name} : pas de budget ou pas de compte`); continue; }
    const totalBudget = own.map((o) => o.plat).filter((p, i, l) => l.indexOf(p) === i).reduce((s, p) => s + (client.budget[p] ?? 0), 0);
    const waiting = subs.filter((s) => s.clientKey === client.key && !alreadyTold(s, month, totalBudget));
    if (!waiting.length && !opts.dryRun) continue;

    const status = budgetStatus(client, await Promise.all(own.map((o) => readSpend(o.a, o.plat, client.currency, range))), fx.rates);
    out.checked++;
    if (!status.complete) { out.skipped.push(`${name} : un compte n'a pas pu être lu`); continue; }
    if (!status.over) continue;
    out.over.push(name);
    const text = composeBudgetMessage(name, month, status);
    if (opts.dryRun) { out.messages.push(text); continue; }

    for (const sub of waiting) {
      // Claimed first: two passes at once never send the same thing twice.
      const claim = await prisma.budgetAlert.updateMany({
        where: { id: sub.id, sentMonth: sub.sentMonth, sentBudget: sub.sentBudget },
        data: { sentMonth: month, sentBudget: status.budget },
      });
      if (!claim.count) continue;
      try {
        const slack = await resolveSlackIdentity(sub.userId);
        if (!slack.slackUserId) throw new SlackDmError("compte inconnu de Slack");
        await sendSlackDm(slack.slackUserId, text);
        out.sent++;
      } catch (e) {
        out.failed.push(`${name} : ${e instanceof SlackDmError ? e.detail : e instanceof Error ? e.message : String(e)}`.slice(0, 200));
        // Not delivered for sure: the next pass tries again. In doubt, never twice.
        if (!(e instanceof SlackDmError && e.uncertain)) {
          await prisma.budgetAlert.updateMany({ where: { id: sub.id }, data: { sentMonth: sub.sentMonth, sentBudget: sub.sentBudget } });
        }
      }
    }
  }
  if (out.failed.length || out.skipped.length) console.warn("[budget-alerts]", [...out.failed, ...out.skipped].join(" ; "));
  return out;
}
