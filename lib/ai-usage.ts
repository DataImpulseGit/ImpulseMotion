/**
 * AI usage ledger — every relay session, recorded per answer with its
 * surface (`feature`), so two questions can be answered from one table:
 *   - billing: what the private client bots consumed on Amazon Bedrock
 *     (provider "bedrock", role "client" = billable);
 *   - token discipline: where the agency's own subscription tokens go
 *     (console, copilote, rapports, analyses…) — the internal view of /admin/usage.
 *
 * The relay ends every session with a `usage` SSE event (list-price cost,
 * tokens, turns, duration, provider, model, effort).
 */

import { prisma } from "@/lib/prisma";

export type AiFeature =
  | "client_bot"
  | "console"
  | "copilot"
  | "copilot_memorize"
  | "report"
  | "report_chat"
  | "creative_analysis"
  | "analyse_copilot"
  | "analyse_opportunity"
  | "analyse_themes"
  | "analyse_playbook"
  | "analyse_agents"
  | "ai_tagging"
  | "recommend"
  | "hq_context"
  | "alert_compose"
  | "alert_ai"
  | "auto_alert"
  | "guide"
  | "routine_compose"
  | "routine_ai_step"
  | "client_alert_compose"
  | "pilot_assistant"
  | "persona"
  | "design_copilot"
  | "mo"
  | "monthly_write"
  | "creas_template"
  | "creas_copy"
  | "competitors_suggest";

export interface RelayUsage {
  provider: string;
  model: string;
  effort: string | null;
  costUsd: number;
  turns: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Reads the relay's `usage` event; null for anything else or a malformed one. */
export function parseUsageEvent(evt: unknown): RelayUsage | null {
  if (!evt || typeof evt !== "object") return null;
  const e = evt as Record<string, unknown>;
  if (e.type !== "usage") return null;
  const t = (e.tokens && typeof e.tokens === "object" ? e.tokens : {}) as Record<string, unknown>;
  return {
    provider: typeof e.provider === "string" ? e.provider : "unknown",
    model: typeof e.model === "string" ? e.model : "unknown",
    effort: typeof e.effort === "string" ? e.effort : null,
    costUsd: num(e.cost),
    turns: Math.round(num(e.turns)),
    durationMs: Math.round(num(e.duration)),
    inputTokens: Math.round(num(t.input)),
    outputTokens: Math.round(num(t.output)),
    cacheReadTokens: Math.round(num(t.cacheRead)),
    cacheWriteTokens: Math.round(num(t.cacheWrite)),
  };
}

export interface UsageContext {
  feature: AiFeature;
  /** Client the session was about (null for the free console). */
  dashboardId?: string | null;
  clientName: string;
  botId?: string | null;
  clientKey?: string | null;
  /** Absent for cron / system runs. */
  user?: { id?: string | null; email?: string | null; role: string } | null;
}

/** Writes one ledger row. Never throws: a ledger failure must not fail the feature. */
export async function recordAiUsage(usage: RelayUsage, ctx: UsageContext): Promise<void> {
  try {
    await prisma.aiUsage.create({
      data: {
        provider: usage.provider,
        model: usage.model,
        feature: ctx.feature,
        dashboardId: ctx.dashboardId ?? null,
        clientName: ctx.clientName,
        botId: ctx.botId ?? null,
        clientKey: ctx.clientKey ?? null,
        userId: ctx.user?.id ?? null,
        userEmail: ctx.user?.email ?? null,
        userRole: ctx.user?.role ?? "system",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        costUsd: usage.costUsd,
        turns: usage.turns,
        durationMs: usage.durationMs,
      },
    });
  } catch (e) {
    console.error(`[ai-usage] ledger failed (${ctx.feature})`, e instanceof Error ? e.message : e);
  }
}

/** Writes one ledger row for a bot answer (any provider; billing filters on Bedrock). */
export async function recordBotUsage(input: {
  usage: RelayUsage;
  bot: { id: string; clientKey: string; dashboard: { id: string; name: string } };
  user: { id: string; email?: string | null; role: string };
}): Promise<void> {
  const { usage, bot, user } = input;
  await recordAiUsage(usage, {
    feature: "client_bot",
    dashboardId: bot.dashboard.id,
    clientName: bot.dashboard.name,
    botId: bot.id,
    clientKey: bot.clientKey,
    user,
  });
}

// ── Monthly report ───────────────────────────────────────────────────────────

export interface UsageRow {
  dashboardId: string | null;
  clientName: string;
  clientKey: string | null;
  userEmail: string | null;
  userRole: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** List-price cost of the call (USD), as stored on the ledger row. */
  costUsd?: number;
}

/** Token counts exactly as Bedrock reports them. The four kinds are priced
 *  differently (cache writes cost more than input, cache reads far less), so
 *  they are never merged: pricing is done by the admin from these numbers. */
export interface UsageTotals {
  messages: number;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  /** What Amazon charges for these calls at list price (USD) — an estimate, the AWS invoice is the reference. */
  costUsd: number;
}

export interface ClientUsage {
  key: string;
  clientName: string;
  clientKey: string | null;
  /** Messages sent by client logins — what gets billed. */
  billable: UsageTotals;
  /** Messages sent by admins / consultants testing the bot. */
  staff: UsageTotals;
  users: Array<{ email: string; role: string } & UsageTotals>;
}

const emptyTotals = (): UsageTotals => ({ messages: 0, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0 });

export const totalTokens = (t: UsageTotals): number => t.inputTokens + t.cacheWriteTokens + t.cacheReadTokens + t.outputTokens;

function add(t: UsageTotals, r: UsageRow): void {
  t.messages += 1;
  t.inputTokens += r.inputTokens;
  t.cacheWriteTokens += r.cacheWriteTokens;
  t.cacheReadTokens += r.cacheReadTokens;
  t.outputTokens += r.outputTokens;
  t.costUsd += r.costUsd ?? 0;
}

/** Groups ledger rows by client (dashboard), splitting client vs staff usage. */
export function summarizeUsage(rows: UsageRow[]): ClientUsage[] {
  const byClient = new Map<string, ClientUsage & { byUser: Map<string, { email: string; role: string } & UsageTotals> }>();
  for (const r of rows) {
    // A deleted-then-recreated dashboard keeps one line per client name.
    const key = r.dashboardId ?? `name:${r.clientName}`;
    let c = byClient.get(key);
    if (!c) {
      c = { key, clientName: r.clientName, clientKey: r.clientKey, billable: emptyTotals(), staff: emptyTotals(), users: [], byUser: new Map() };
      byClient.set(key, c);
    }
    add(r.userRole === "client" ? c.billable : c.staff, r);
    const email = r.userEmail ?? "(inconnu)";
    let u = c.byUser.get(email);
    if (!u) { u = { email, role: r.userRole, ...emptyTotals() }; c.byUser.set(email, u); }
    add(u, r);
  }
  return [...byClient.values()]
    .map(({ byUser, ...c }) => ({ ...c, users: [...byUser.values()].sort((a, b) => totalTokens(b) - totalTokens(a)) }))
    .sort((a, b) => totalTokens(b.billable) + totalTokens(b.staff) - (totalTokens(a.billable) + totalTokens(a.staff)));
}

export interface FeatureUsage extends UsageTotals {
  feature: string;
  provider: string;
  model: string;
  turns: number;
  /** Average tokens per session, all kinds summed — the "how heavy is one message" figure. */
  avgTokensPerMessage: number;
}

/** Token spend per surface × provider × model — the internal, non-billing view. */
export function summarizeByFeature(rows: Array<UsageRow & { feature: string; provider: string; model: string; turns: number }>): FeatureUsage[] {
  const by = new Map<string, FeatureUsage>();
  for (const r of rows) {
    const key = `${r.feature}|${r.provider}|${r.model}`;
    let f = by.get(key);
    if (!f) { f = { feature: r.feature, provider: r.provider, model: r.model, turns: 0, avgTokensPerMessage: 0, ...emptyTotals() }; by.set(key, f); }
    add(f, r);
    f.turns += r.turns;
  }
  return [...by.values()]
    .map((f) => ({ ...f, avgTokensPerMessage: f.messages ? Math.round(totalTokens(f) / f.messages) : 0 }))
    .sort((a, b) => totalTokens(b) - totalTokens(a));
}

/** What one person — or the application itself, for the scheduled runs — consumed. */
export interface ProfileUsage extends UsageTotals {
  /** user id, else email, else "system" */
  key: string;
  userId: string | null;
  email: string | null;
  /** filled by the caller from the accounts (lib/ai-usage knows no name) */
  name: string | null;
  role: string;
  /** every counter summed */
  tokens: number;
  /** share of the month's tokens, 0 → 1 */
  share: number;
  /** list-price value reported by the model runtime (USD) — indicative on a subscription */
  costUsd: number;
  /** tokens that ran on the subscription / on Bedrock */
  subscriptionTokens: number;
  bedrockTokens: number;
  features: Array<{ feature: string; tokens: number } & UsageTotals>;
}

export const SYSTEM_PROFILE = "system";

/**
 * Token spend per profile — who consumes what. Rows without a person
 * (scheduled reports, automatic alerts) are gathered under one line, so the
 * total of the table is the total of the month.
 */
export function summarizeByUser(rows: Array<UsageRow & { feature: string; provider: string; userId: string | null; costUsd: number }>): ProfileUsage[] {
  const by = new Map<string, ProfileUsage & { byFeature: Map<string, { feature: string; tokens: number } & UsageTotals> }>();
  let all = 0;
  for (const r of rows) {
    const key = r.userId ?? (r.userEmail ? `email:${r.userEmail.toLowerCase()}` : SYSTEM_PROFILE);
    let p = by.get(key);
    if (!p) {
      p = {
        key, userId: r.userId, email: r.userEmail, name: null, role: key === SYSTEM_PROFILE ? SYSTEM_PROFILE : r.userRole,
        tokens: 0, share: 0, subscriptionTokens: 0, bedrockTokens: 0, features: [], byFeature: new Map(), ...emptyTotals(),
      };
      by.set(key, p);
    }
    const tokens = r.inputTokens + r.cacheWriteTokens + r.cacheReadTokens + r.outputTokens;
    add(p, r);
    p.email ??= r.userEmail;
    p.tokens += tokens;
    if (r.provider === "bedrock") p.bedrockTokens += tokens; else p.subscriptionTokens += tokens;
    let f = p.byFeature.get(r.feature);
    if (!f) { f = { feature: r.feature, tokens: 0, ...emptyTotals() }; p.byFeature.set(r.feature, f); }
    add(f, r);
    f.tokens += tokens;
    all += tokens;
  }
  return [...by.values()]
    .map(({ byFeature, ...p }) => ({
      ...p,
      costUsd: Math.round(p.costUsd * 100) / 100,
      share: all > 0 ? Math.round((p.tokens / all) * 10_000) / 10_000 : 0,
      features: [...byFeature.values()].sort((a, b) => b.tokens - a.tokens),
    }))
    .sort((a, b) => b.tokens - a.tokens);
}

/** One line per profile and surface — ready for a spreadsheet. */
export function profilesCsv(month: string, profiles: ProfileUsage[]): string {
  const lines = [["mois", "profil", "email", "role", "surface", "messages", "tokens_entree", "tokens_cache_ecrit", "tokens_cache_lu", "tokens_sortie", "tokens_total"].join(";")];
  for (const p of profiles) {
    for (const f of p.features) {
      lines.push([
        month, p.name ?? (p.key === SYSTEM_PROFILE ? "Automatique" : ""), p.email ?? "", p.role, f.feature,
        f.messages, f.inputTokens, f.cacheWriteTokens, f.cacheReadTokens, f.outputTokens, f.tokens,
      ].map(csvCell).join(";"));
    }
  }
  return lines.join("\n") + "\n";
}

/** "2026-09" → [start, end) in UTC; invalid or missing → the current month. */
export function monthRange(month: string | null | undefined, now = new Date()): { month: string; start: Date; end: Date } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? "");
  const y = m ? Number(m[1]) : now.getUTCFullYear();
  const mo = m ? Number(m[2]) - 1 : now.getUTCMonth();
  const start = new Date(Date.UTC(y, mo, 1));
  const end = new Date(Date.UTC(y, mo + 1, 1));
  return { month: `${y}-${String(mo + 1).padStart(2, "0")}`, start, end };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One line per client and user — ready for a spreadsheet (";" separator, fr-FR Excel). */
export function usageCsv(month: string, clients: ClientUsage[]): string {
  const lines = [["mois", "client", "client_key", "utilisateur", "role", "facturable", "messages", "tokens_entree", "tokens_cache_ecrit", "tokens_cache_lu", "tokens_sortie", "cout_amazon_usd"].join(";")];
  for (const c of clients) {
    for (const u of c.users) {
      lines.push([
        month, c.clientName, c.clientKey ?? "", u.email, u.role, u.role === "client" ? "oui" : "non",
        u.messages, u.inputTokens, u.cacheWriteTokens, u.cacheReadTokens, u.outputTokens, u.costUsd.toFixed(2).replace(".", ","),
      ].map(csvCell).join(";"));
    }
  }
  return lines.join("\n") + "\n";
}

// ── Month by month ───────────────────────────────────────────────────────────

export interface MonthCell { messages: number; tokens: number; costUsd: number }
export interface MonthlyUsage {
  /** "YYYY-MM", oldest first. */
  months: string[];
  clients: Array<{ key: string; clientName: string; byMonth: Record<string, MonthCell>; total: MonthCell }>;
  totals: Record<string, MonthCell>;
}

/** The `count` months ending with `month`, oldest first. */
export function lastMonths(month: string, count: number): string[] {
  const [y, m] = month.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/** Per client and per month: messages, tokens and Amazon cost — client and staff calls together (all of it is on the AWS invoice). */
export function summarizeByMonth(rows: Array<UsageRow & { createdAt: Date }>, months: string[]): MonthlyUsage {
  const cell = (): MonthCell => ({ messages: 0, tokens: 0, costUsd: 0 });
  const bump = (c: MonthCell, r: UsageRow) => { c.messages += 1; c.tokens += r.inputTokens + r.cacheWriteTokens + r.cacheReadTokens + r.outputTokens; c.costUsd += r.costUsd ?? 0; };
  const totals: Record<string, MonthCell> = Object.fromEntries(months.map((m) => [m, cell()]));
  const byClient = new Map<string, MonthlyUsage["clients"][number]>();
  for (const r of rows) {
    const m = `${r.createdAt.getUTCFullYear()}-${String(r.createdAt.getUTCMonth() + 1).padStart(2, "0")}`;
    if (!totals[m]) continue;
    const key = r.dashboardId ?? `name:${r.clientName}`;
    let c = byClient.get(key);
    if (!c) { c = { key, clientName: r.clientName, byMonth: {}, total: cell() }; byClient.set(key, c); }
    bump((c.byMonth[m] ??= cell()), r);
    bump(c.total, r);
    bump(totals[m], r);
  }
  return { months, clients: [...byClient.values()].sort((a, b) => b.total.costUsd - a.total.costUsd || b.total.tokens - a.total.tokens), totals };
}
