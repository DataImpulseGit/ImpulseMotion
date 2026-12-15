/**
 * The figures of a monthly: every channel read at the same time, the month
 * against the calendar month before and the same month of the year before.
 *
 * Totals come from the platforms themselves, day by day (lib/account-days.ts):
 * one series per account gives the month, the month before and the year to
 * date; a second one the same month of last year. The warehouse only names the
 * campaigns and the creatives. A channel that does not answer keeps its place
 * in the document, with the reason: a missing figure is said, never hidden,
 * and never replaced by a partial one.
 *
 * The readings are given by the caller (lib/mo/tools.ts), so the rules are
 * tested without a platform.
 */

import { deriveMetrics, type Metrics } from "@/lib/ads-warehouse/query";
import { sumDays, type DaySums } from "@/lib/account-days";
import { int, money, pct, times } from "@/lib/mo/format";
import { PLATFORM_LABELS, capitalize, compareLabelOf, defaultTitle, monthLabel, shortMonthLabel, type MonthlyCreative, type MonthlyDoc, type MonthlyKpi, type MonthlyRange, type MonthlyRanges, type MonthlySection, type MonthlyTable, type MonthlyTone } from "@/lib/mo/monthly";

export interface FigureReads {
  /** One row per day of an account, live; rejects when the platform does not answer. */
  days(platform: string, accountId: string, range: MonthlyRange): Promise<DaySums[]>;
  /** The month by campaign, and the currency of the accounts. */
  campaigns(platform: string): Promise<{ table?: MonthlyTable; currency: string | null }>;
  /** The creatives that carried the spend (never asked for Google: a search ad has no picture). */
  creatives(platform: string): Promise<MonthlyCreative[]>;
}
/** How long each reading took, for the logs: no client, no figure in there. */
export type StepLog = (step: string, ms: number, ok: boolean) => void;

interface Channel { platform: string; currency: string | null; month: Metrics; previous: Metrics | null; year: Metrics | null; ytd: Metrics | null; table?: MonthlyTable; creatives: MonthlyCreative[] | null; failed?: boolean; /** Last year was asked for and did not come: not the same as « nothing spent last year » (`year` null). */ yearUnread?: boolean }

const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
const change = (now: number, before: number | undefined): number | null => (now && before ? Math.round(((now - before) / before) * 100) : null);
const signed = (d: number) => (d === 0 ? "=" : `${d > 0 ? "+" : ""}${d} %`);
const meaning = (d: number, better: "up" | "down" | "none"): MonthlyTone => (d === 0 || better === "none" ? "neutral" : (d > 0) === (better === "up") ? "good" : "bad");

type Line = { label: string; format: (v: number) => string; of: (m: Metrics) => number; better: "up" | "down" | "none" };
function tile(l: Line, m: Metrics, p: Metrics | null, y: Metrics | null, yearName: string): MonthlyKpi {
  const v = l.of(m); const d = change(v, p ? l.of(p) : undefined); const dy = change(v, y ? l.of(y) : undefined);
  return { label: l.label, value: l.format(v), ...(d === null ? {} : { delta: signed(d), tone: meaning(d, l.better) }), ...(dy === null ? {} : { year: `${signed(dy)} vs ${yearName}`, yearTone: meaning(dy, l.better) }) };
}

/** The event an account is judged on, under its own name: leads are never shown as purchases, TikTok counts its optimisation event. */
function resultOf(platform: string, m: Metrics): { word: string; cost: string; of: (x: Metrics) => number } | null {
  if (platform === "tiktok") return m.conversions ? { word: "Conv. (optimisation)", cost: "Coût / conv.", of: (x) => x.conversions } : null;
  if (m.leads && !m.purchases) return { word: "Leads", cost: "CPL", of: (x) => x.leads };
  if (m.purchases) return platform === "meta" ? { word: "Achats", cost: "Coût par achat", of: (x) => x.purchases } : { word: "Conversions", cost: "CPA", of: (x) => x.purchases };
  return m.conversions ? { word: "Conversions", cost: "CPA", of: (x) => x.conversions } : null;
}
const SPEND = (cur: string | null, label = "Dépense"): Line => ({ label, format: (v) => money(v, cur), of: (m) => m.spend, better: "none" });

export function channelKpis(platform: string, m: Metrics, p: Metrics | null, y: Metrics | null, cur: string | null, yearName: string): MonthlyKpi[] {
  const out: Line[] = [SPEND(cur)];
  const result = resultOf(platform, m);
  const cost = (of: (x: Metrics) => number) => (x: Metrics) => (of(x) > 0 ? x.spend / of(x) : 0);
  if (result) out.push({ label: result.word, format: int, of: result.of, better: "up" }, { label: result.cost, format: (v) => money(v, cur), of: cost(result.of), better: "down" });
  if (m.leads && m.purchases && !near(m.leads, m.purchases)) out.push({ label: "Leads", format: int, of: (x) => x.leads, better: "up" }, { label: "CPL", format: (v) => money(v, cur), of: cost((x) => x.leads), better: "down" });
  if (m.roas && !m.roasUnavailable && platform !== "tiktok") out.push({ label: "ROAS", format: times, of: (x) => x.roas, better: "up" });
  if (m.ctr) out.push({ label: "CTR", format: pct, of: (x) => x.ctr, better: "up" });
  if (m.cpm) out.push({ label: "CPM", format: (v) => money(v, cur), of: (x) => x.cpm, better: "down" });
  return out.slice(0, 7).map((l) => tile(l, m, p, y, yearName));
}

/** All channels together: only what adds up (spend, impressions). Conversions stay by channel, each platform counts its own. */
function overview(channels: Channel[], key: "month" | "ytd", silent: string[], yearName: string): { kpis: MonthlyKpi[]; table?: MonthlyTable } {
  const list = channels.filter((c) => c[key]);
  if (!list.length) return { kpis: [] };
  const previousOf = (c: Channel) => (key === "month" ? c.previous : null); const yearOf = (c: Channel) => (key === "month" ? c.year : null);
  if (list.length === 1 && !silent.length) return { kpis: channelKpis(list[0].platform, list[0][key]!, previousOf(list[0]), yearOf(list[0]), list[0].currency, yearName) };
  const cur = list[0].currency; const oneCurrency = new Set(list.map((c) => c.currency ?? "EUR")).size === 1;
  const sum = (ms: Array<Metrics | null>) => { const found = ms.filter((m): m is Metrics => !!m); return found.length ? { ...found[0], spend: found.reduce((n, m) => n + m.spend, 0), impressions: found.reduce((n, m) => n + m.impressions, 0) } : null; };
  const total = sum(list.map((c) => c[key]))!; const p = sum(list.map(previousOf)); 
  // One last year missing and the total would compare two platforms with one: no change is shown rather than a false one.
  const y = key === "month" && list.some((c) => c.yearUnread) ? null : sum(list.map(yearOf));
  const missing = silent.length ? ` (sans ${silent.join(", ")})` : "";
  const kpis = [
    ...(oneCurrency ? [tile(SPEND(cur, `Dépense totale${missing}`), total, p, y, yearName)] : []),
    ...(total.impressions ? [tile({ label: `Impressions${missing}`, format: int, of: (m) => m.impressions, better: "up" }, total, p, y, yearName)] : []),
    ...list.map((c) => tile(SPEND(c.currency, `Dépense ${(PLATFORM_LABELS[c.platform] ?? c.platform).replace(/ Ads$/, "")}`), c[key]!, previousOf(c), yearOf(c), yearName)),
  ];
  const withYear = list.some(yearOf);
  const cell = (c: Channel, l: Line) => { const v = l.of(c[key]!); if (!v) return "—"; const before = previousOf(c); const d = change(v, before ? l.of(before) : undefined); return `${l.format(v)}${d === null ? "" : ` (${signed(d)})`}`; };
  const rows = list.map((c) => {
    const result = resultOf(c.platform, c[key]!);
    const y0 = yearOf(c); const dy = y0 ? change(c[key]!.spend, y0.spend) : null;
    return [
      PLATFORM_LABELS[c.platform] ?? c.platform, cell(c, SPEND(c.currency)),
      result ? `${cell(c, { label: "", format: int, of: result.of, better: "up" })} ${result.word.toLowerCase()}` : "—",
      result ? cell(c, { label: "", format: (v) => money(v, c.currency), of: (m) => (result.of(m) > 0 ? m.spend / result.of(m) : 0), better: "down" }) : "—",
      c.platform !== "tiktok" && !c[key]!.roasUnavailable ? cell(c, { label: "", format: times, of: (m) => m.roas, better: "up" }) : "—",
      // A column for last year only when there was one.
      ...(withYear ? [c.yearUnread ? "non lu" : dy === null ? "—" : signed(dy)] : []),
    ];
  });
  return { kpis, table: { columns: ["Plateforme", "Dépense", "Résultats", "Coût / résultat", "ROAS", ...(withYear ? [`Dépense vs ${yearName}`] : [])], rows } };
}

const timed = async <T,>(step: string, log: StepLog, fn: () => Promise<T>): Promise<T> => {
  const t0 = Date.now();
  try { const out = await fn(); log(step, Date.now() - t0, true); return out; } catch (e) { log(step, Date.now() - t0, false); throw e; }
};

/**
 * Reads the channels of a client and lays the sections out. Null when nobody spent anything on the month.
 * Never throws for a channel: a platform that fails is a section with its reason.
 */
export async function monthlyFigures(accounts: Array<{ platform: string; id: string }>, ranges: MonthlyRanges, reads: FigureReads, log: StepLog = () => undefined): Promise<{ sections: MonthlySection[]; compareLabel: string; silent: string[]; /** Platforms read for the month, not for last year. */ yearUnread: string[] } | null> {
  const platforms = [...new Set(accounts.map((a) => a.platform))].filter((p) => p in PLATFORM_LABELS);
  const from = ranges.ytd && ranges.ytd.since < ranges.previous.since ? ranges.ytd.since : ranges.previous.since;
  const all = await Promise.all(platforms.map(async (platform): Promise<Channel> => {
    const ids = accounts.filter((a) => a.platform === platform).map((a) => a.id);
    const read = (range: MonthlyRange) => Promise.all(ids.map((id) => reads.days(platform, id, range))).then((l) => l.flat());
    const [days, lastYear, campaigns, creatives] = await Promise.all([
      timed(`chiffres ${platform}`, log, () => read({ since: from, until: ranges.period.until })).catch(() => null),
      // Last year is a plus: without an answer the month stays, and the card says the comparison is missing.
      timed(`chiffres ${platform} N-1`, log, () => read(ranges.year)).catch(() => null),
      timed(`campagnes ${platform}`, log, () => reads.campaigns(platform)).catch(() => ({ currency: null }) as { table?: MonthlyTable; currency: string | null }),
      platform === "google" ? Promise.resolve([] as MonthlyCreative[]) : timed(`créas ${platform}`, log, () => reads.creatives(platform)).catch(() => null),
    ]);
    const of = (rows: DaySums[], range: MonthlyRange | null) => { if (!range) return null; const s = sumDays(rows, range); return s.spend > 0 ? deriveMetrics(s, null) : null; };
    const none = deriveMetrics(sumDays([], ranges.period), null);
    return { platform, currency: campaigns.currency, month: (days && of(days, ranges.period)) ?? none, previous: days && of(days, ranges.previous), year: lastYear && of(lastYear, ranges.year), ytd: days && of(days, ranges.ytd), ...(campaigns.table ? { table: campaigns.table } : {}), creatives, ...(days ? {} : { failed: true }), ...(days && !lastYear ? { yearUnread: true } : {}) };
  }));
  // An account at rest is not a channel of this month; one that stopped since the month before is.
  const channels = all.filter((c) => c.failed || c.month.spend > 0 || c.previous);
  if (!channels.length) return null;
  const read = channels.filter((c) => !c.failed);
  const silent = channels.filter((c) => c.failed).map((c) => PLATFORM_LABELS[c.platform]);
  const yearName = shortMonthLabel(ranges.year.since.slice(0, 7));
  const yearUnread = read.filter((c) => c.yearUnread).map((c) => PLATFORM_LABELS[c.platform]);
  const unread = (names: string[]) => `${capitalize(monthLabel(ranges.year.since.slice(0, 7)))} n'a pas pu être lu pour ${names.join(" et ")}`;
  const totalNote = yearUnread.length ? { note: `${unread(yearUnread)}${read.length > 1 ? " : pas d'évolution sur un an pour le total" : ""}` } : {};
  const sections: MonthlySection[] = [{ id: "contexte", kind: "context", title: defaultTitle({ kind: "context" }), lists: {} }];
  const nobody = silent.length > 1 ? `${silent.slice(0, -1).join(", ")} et ${silent[silent.length - 1]} n'ont pas répondu` : `${silent[0]} n'a pas répondu`;
  sections.push({ id: "global", kind: "overview", title: defaultTitle({ kind: "overview" }), ...overview(read, "month", silent, yearName), ...(read.length ? {} : { error: nobody }), ...totalNote, lists: {} });
  if (ranges.ytd && read.length) sections.push({ id: "annee", kind: "ytd", title: defaultTitle({ kind: "ytd" }), ...overview(read, "ytd", silent, yearName), lists: {} });
  for (const c of channels) {
    const { platform } = c; const name = PLATFORM_LABELS[platform];
    sections.push({
      id: platform, kind: "channel", platform, title: defaultTitle({ kind: "channel", platform }), lists: {},
      ...(c.failed ? { error: `${name} n'a pas répondu` } : { kpis: channelKpis(platform, c.month, c.previous, c.year, c.currency, yearName), ...(c.table ? { table: c.table } : {}), ...(c.yearUnread ? { note: unread([name]) } : {}) }),
    });
    if (platform !== "google") sections.push({ id: `creas-${platform}`, kind: "creatives", platform, title: defaultTitle({ kind: "creatives", platform }), creatives: c.creatives ?? [], lists: {}, ...(c.creatives ? {} : { error: `Les créas ${name} n'ont pas pu être lues` }) });
  }
  sections.push({ id: "suite", kind: "next", title: defaultTitle({ kind: "next" }), lists: {} });
  return { sections, compareLabel: compareLabelOf(`${ranges.period.since.slice(0, 7)}`, ranges, { previous: read.some((c) => c.previous), year: read.some((c) => c.year) }), silent, yearUnread };
}

/**
 * New figures in a document already worked on (« Réessayer »): figures, reasons and comparison are replaced; the
 * texts, the verdicts and the creatives chosen stay. A section the person took out does not come back.
 */
export function withFreshFigures(doc: MonthlyDoc, fresh: { sections: MonthlySection[]; compareLabel: string }): MonthlyDoc {
  return {
    ...doc, compareLabel: fresh.compareLabel,
    sections: doc.sections.map((s) => {
      const f = fresh.sections.find((x) => x.id === s.id && x.kind === s.kind);
      if (!f) return s;
      // Still silent: what was read before is better than nothing, unless there was nothing.
      if (f.error && (s.kpis?.length || s.creatives?.length)) return s;
      const { error: _old, note: _n, kpis: _k, table: _t, ...kept } = s; void _old; void _n; void _k; void _t;
      return { ...kept, ...(f.kpis ? { kpis: f.kpis } : {}), ...(f.table ? { table: f.table } : {}), ...(f.error ? { error: f.error } : {}), ...(f.note ? { note: f.note } : {}), ...(s.kind === "creatives" ? { creatives: s.creatives?.length ? s.creatives : f.creatives ?? [] } : {}) };
    }),
  };
}
