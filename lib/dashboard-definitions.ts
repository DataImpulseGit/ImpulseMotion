/**
 * Per-dashboard definitions: what an agency used to keep in its reporting hub
 * (custom dimensions and custom metrics), rebuilt here so the dashboards read
 * the ad platforms directly.
 *
 *   segments — a label computed from names (« Zone » = NA when the campaign
 *              name contains "NA ", Brand / Non-Brand, …), first matching rule wins.
 *   metrics  — a named count or amount made of precise platform events
 *              (« Leads » = these Google conversion actions + this Meta action).
 *   ratios   — one metric divided by another (« CP Lead » = cost / Leads).
 *
 * Client-safe (no Node, no Prisma). `fromFunnelFields` converts the rule JSON
 * of a Funnel workspace (Fields API) into these definitions and reports what
 * it could not translate instead of guessing.
 */

export type DefPlatform = "meta" | "google" | "tiktok";
export const DEF_PLATFORMS: readonly DefPlatform[] = ["meta", "google", "tiktok"];

/** `regex` = a regular expression found anywhere in the name (« \\[(.*?)\\] » = something between square brackets). */
export const TEXT_OPS = ["contains", "icontains", "notcontains", "noticontains", "startswith", "istartswith", "eq", "regex"] as const;
export type TextOp = (typeof TEXT_OPS)[number];
export interface TextTest { op: TextOp; value: string }

export const NAME_FIELDS = ["campaign", "adGroup", "ad"] as const;
export type NameField = (typeof NAME_FIELDS)[number];

/** One condition: the field passes when ANY of its tests passes. */
export interface Condition { field: NameField; any: TextTest[] }
/**
 * The value read in the name itself: what the rule's first `regex` test found
 * (group 0 = the whole match, 1 = the first parenthesis), minus the `remove` texts.
 */
export interface Capture { group: number; remove?: string[] }
/**
 * One rule: applies when ALL its conditions pass (and the platform matches, when set).
 * With `capture`, the value is taken from the name (« [Video A] » → « Video A ») and `value` is unused.
 */
export interface SegmentRule {
  platform?: DefPlatform; when: Condition[]; value: string; capture?: Capture;
  /** The rule holds for the lines of these ad accounts only (a brand with one account per country: « this account is FR »). */
  accounts?: string[];
}
export interface SegmentDef { id: string; name: string; rules: SegmentRule[]; fallback: string }

export const TERM_KINDS = ["google_conversion", "google_conversion_value", "meta_action", "meta_action_value", "tiktok_field"] as const;
export type TermKind = (typeof TERM_KINDS)[number];
/**
 * One addend of a metric: a Google conversion action, a Meta action type or a TikTok report field.
 * A Google action is designated by its id (`key`), or with `by` by its name / its category:
 * every action whose name (category) contains `key` — is exactly `key` with `exact` — counts.
 * `all` reads « all conversions » (secondary actions included) instead of « conversions ».
 */
export interface MetricTerm {
  platform: DefPlatform; kind: TermKind; key: string; label?: string; factor?: number;
  by?: "name" | "category"; exact?: boolean; all?: boolean;
}
export interface MetricDef { id: string; name: string; unit: "number" | "money"; terms: MetricTerm[] }

export const BASE_MEASURES = ["cost", "clicks", "impressions"] as const;
export interface RatioDef { id: string; name: string; unit: "number" | "money" | "percent"; numerator: string; denominator: string }

/** Meta attribution windows whose conversions are added up (« 7 j clic + 1 j vue » = ["7d_click", "1d_view"]). */
export const META_WINDOWS = ["1d_click", "7d_click", "28d_click", "1d_view", "1d_ev"] as const;
export type MetaWindow = (typeof META_WINDOWS)[number];

export interface DashboardDefinitions {
  segments: SegmentDef[]; metrics: MetricDef[]; ratios: RatioDef[];
  /**
   * How Meta conversions are attributed in this dashboard's custom figures.
   * Absent = each ad set's own setting (what Ads Manager shows by default).
   */
  metaWindows?: MetaWindow[];
  /** "link" = Meta « clicks » are link clicks only (some weekly reports count them so); absent = every click on the ad. */
  metaClicks?: "link";
  /**
   * More accounts of the same client read with the dashboard's own (a brand
   * with one Meta account per country, a second Google account). They enter
   * the custom figures only, and only on a CONSULTANT dashboard — a client
   * dashboard reads the accounts it is bound to, nothing else.
   */
  extraAccounts?: { meta?: string[]; google?: string[] };
}
export const EMPTY_DEFINITIONS: DashboardDefinitions = { segments: [], metrics: [], ratios: [] };

const MAX = { segments: 12, rules: 80, conditions: 6, tests: 12, metrics: 40, terms: 40, ratios: 40, text: 120 };

const str = (v: unknown, max = MAX.text): string => (typeof v === "string" ? v.slice(0, max) : "");
const slug = (v: unknown): string => str(v, 60).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const REGEX_MAX = 200;
const regexCache = new Map<string, RegExp | null>();
/** Compiled once; null for a pattern that does not compile or is too long (it then never matches). */
export function compileRegex(pattern: string): RegExp | null {
  if (!regexCache.has(pattern)) {
    let re: RegExp | null = null;
    if (pattern.length <= REGEX_MAX) { try { re = new RegExp(pattern); } catch { re = null; } }
    regexCache.set(pattern, re);
  }
  return regexCache.get(pattern) ?? null;
}

function parseTest(v: unknown): TextTest | null {
  if (!isObj(v)) return null;
  const op = TEXT_OPS.find((o) => o === v.op);
  const value = str(v.value, REGEX_MAX);
  if (!op || !value) return null;
  if (op === "regex" && !compileRegex(value)) return null;
  return { op, value };
}

function parseCapture(v: unknown, when: Condition[]): Capture | null {
  if (!isObj(v) || !when.some((c) => c.any.some((t) => t.op === "regex"))) return null;
  const group = Number(v.group);
  if (!Number.isInteger(group) || group < 0 || group > 9) return null;
  const remove = arr(v.remove).map((x) => str(x, 20)).filter(Boolean).slice(0, 6);
  return { group, ...(remove.length ? { remove } : {}) };
}

function parseCondition(v: unknown): Condition | null {
  if (!isObj(v)) return null;
  const field = NAME_FIELDS.find((f) => f === v.field);
  const any = arr(v.any).slice(0, MAX.tests).map(parseTest).filter((t): t is TextTest => !!t);
  return field && any.length ? { field, any } : null;
}

/** Tolerant parser: anything malformed is dropped, ids are unique slugs. */
export function parseDefinitions(input: unknown): DashboardDefinitions {
  let raw: unknown = input;
  if (typeof input === "string") {
    try { raw = JSON.parse(input); } catch { return { ...EMPTY_DEFINITIONS }; }
  }
  if (!isObj(raw)) return { segments: [], metrics: [], ratios: [] };
  const seen = new Set<string>();
  const uniqueId = (wanted: unknown, name: string): string => {
    const base = slug(wanted) || slug(name) || "def";
    let id = base;
    for (let n = 2; seen.has(id); n++) id = `${base}_${n}`;
    seen.add(id);
    return id;
  };

  const segments: SegmentDef[] = [];
  for (const s of arr(raw.segments).slice(0, MAX.segments)) {
    if (!isObj(s)) continue;
    const name = str(s.name).trim();
    if (!name) continue;
    const rules: SegmentRule[] = [];
    for (const r of arr(s.rules).slice(0, MAX.rules)) {
      if (!isObj(r)) continue;
      const value = str(r.value).trim();
      const when = arr(r.when).slice(0, MAX.conditions).map(parseCondition).filter((c): c is Condition => !!c);
      const platform = DEF_PLATFORMS.find((p) => p === r.platform);
      const capture = parseCapture(r.capture, when);
      const accounts = [...new Set(arr(r.accounts).map((x) => String(x ?? "").replace(/^act_/, "").replace(/\D/g, "")).filter((x) => /^\d{6,20}$/.test(x)))].slice(0, 12);
      // A rule without condition is only meaningful per platform or per account (« every Google row is … », « this account is FR »).
      if ((!value && !capture) || (!when.length && !platform && !accounts.length)) continue;
      rules.push({ ...(platform ? { platform } : {}), when, value, ...(capture ? { capture } : {}), ...(accounts.length ? { accounts } : {}) });
    }
    segments.push({ id: uniqueId(s.id, name), name, rules, fallback: str(s.fallback).trim() || "Autre" });
  }

  const metrics: MetricDef[] = [];
  for (const m of arr(raw.metrics).slice(0, MAX.metrics)) {
    if (!isObj(m)) continue;
    const name = str(m.name).trim();
    if (!name) continue;
    const terms: MetricTerm[] = [];
    for (const t of arr(m.terms).slice(0, MAX.terms)) {
      if (!isObj(t)) continue;
      const platform = DEF_PLATFORMS.find((p) => p === t.platform);
      const kind = TERM_KINDS.find((k) => k === t.kind);
      const key = str(t.key, 200).trim();
      if (!platform || !kind || !key || !kindFitsPlatform(kind, platform)) continue;
      const factor = typeof t.factor === "number" && Number.isFinite(t.factor) && t.factor !== 1 ? t.factor : undefined;
      const label = str(t.label).trim();
      const google = platform === "google";
      const by = google && (t.by === "name" || t.by === "category") ? t.by : undefined;
      terms.push({
        platform, kind, key, ...(label ? { label } : {}), ...(factor !== undefined ? { factor } : {}),
        ...(by ? { by } : {}), ...(by && t.exact === true ? { exact: true } : {}), ...(google && t.all === true ? { all: true } : {}),
      });
    }
    if (!terms.length) continue;
    // A metric named after a base measure (« Clicks » = Meta link clicks, in the reports) would be added on
    // top of that measure and count it twice: the base measure stands, read as the dashboard says (metaClicks).
    const id = uniqueId(m.id, name);
    if ((BASE_MEASURES as readonly string[]).includes(id)) continue;
    metrics.push({ id, name, unit: m.unit === "money" ? "money" : "number", terms });
  }

  const known = new Set<string>([...BASE_MEASURES, ...metrics.map((m) => m.id)]);
  const ratios: RatioDef[] = [];
  for (const r of arr(raw.ratios).slice(0, MAX.ratios)) {
    if (!isObj(r)) continue;
    const name = str(r.name).trim();
    const numerator = str(r.numerator);
    const denominator = str(r.denominator);
    if (!name || !known.has(numerator) || !known.has(denominator) || numerator === denominator) continue;
    const unit = r.unit === "money" || r.unit === "percent" ? r.unit : "number";
    ratios.push({ id: uniqueId(r.id, name), name, unit, numerator, denominator });
  }
  const metaWindows = META_WINDOWS.filter((w) => arr(raw.metaWindows).includes(w));
  const ids = (v: unknown): string[] => [...new Set(arr(v).map((x) => String(x ?? "").replace(/^act_/, "").replace(/\D/g, "")).filter((x) => /^\d{6,20}$/.test(x)))].slice(0, 8);
  const extra = isObj(raw.extraAccounts) ? { meta: ids(raw.extraAccounts.meta), google: ids(raw.extraAccounts.google) } : { meta: [], google: [] };
  const extraAccounts = extra.meta.length || extra.google.length ? { extraAccounts: { ...(extra.meta.length ? { meta: extra.meta } : {}), ...(extra.google.length ? { google: extra.google } : {}) } } : {};
  return { segments, metrics, ratios, ...(metaWindows.length ? { metaWindows } : {}), ...(raw.metaClicks === "link" ? { metaClicks: "link" as const } : {}), ...extraAccounts };
}

/** « Ad | 7-day click, 1-day view | Actions… » (the label of a Funnel Facebook source) → the windows it reads; null = the ad sets' own setting. */
export function metaWindowsFromFunnelLabel(label: string): MetaWindow[] | null {
  const out: MetaWindow[] = [];
  for (const m of label.matchAll(/(\d+)-day (click|view)/g)) {
    const w = `${m[1]}d_${m[2]}`;
    const known = META_WINDOWS.find((x) => x === w);
    if (known && !out.includes(known)) out.push(known);
  }
  return out.length ? out : null;
}

function kindFitsPlatform(kind: TermKind, platform: DefPlatform): boolean {
  if (kind.startsWith("google_")) return platform === "google";
  if (kind.startsWith("meta_")) return platform === "meta";
  return platform === "tiktok";
}

export function testText(test: TextTest, text: string | null | undefined): boolean {
  const t = text ?? "";
  switch (test.op) {
    case "contains": return t.includes(test.value);
    case "icontains": return t.toLowerCase().includes(test.value.toLowerCase());
    case "notcontains": return !t.includes(test.value);
    case "noticontains": return !t.toLowerCase().includes(test.value.toLowerCase());
    case "startswith": return t.startsWith(test.value);
    case "istartswith": return t.toLowerCase().startsWith(test.value.toLowerCase());
    case "eq": return t === test.value;
    case "regex": return !!compileRegex(test.value)?.test(t);
  }
}

/** What a capture rule reads in the names: the first regex test that matches gives the value. */
function capturedValue(rule: SegmentRule, names: RowNames): string | null {
  if (!rule.capture) return null;
  for (const c of rule.when) {
    for (const t of c.any) {
      if (t.op !== "regex") continue;
      const m = compileRegex(t.value)?.exec(names[c.field] ?? "");
      if (!m) continue;
      let value = m[rule.capture.group] ?? "";
      for (const r of rule.capture.remove ?? []) value = value.split(r).join("");
      return value.trim() || null;
    }
  }
  return null;
}

export type RowNames = Partial<Record<NameField, string | null>>;

/** The segment value of one row (campaign / ad group / ad names) on one platform. */
export function segmentValue(def: SegmentDef, platform: DefPlatform, names: RowNames, account?: string | null): string {
  for (const rule of def.rules) {
    if (rule.platform && rule.platform !== platform) continue;
    if (rule.accounts && !(account && rule.accounts.includes(account))) continue;
    if (!rule.when.every((c) => c.any.some((t) => testText(t, names[c.field])))) continue;
    if (!rule.capture) return rule.value;
    const captured = capturedValue(rule, names);
    if (captured) return captured;
  }
  return def.fallback;
}

/** Name fields a segment needs, so a reader knows which level to fetch (campaign is enough most of the time). */
export function segmentFields(def: SegmentDef, platform: DefPlatform): NameField[] {
  const out = new Set<NameField>();
  for (const r of def.rules) if (!r.platform || r.platform === platform) for (const c of r.when) out.add(c.field);
  return NAME_FIELDS.filter((f) => out.has(f));
}

export function termsFor(def: MetricDef, platform: DefPlatform): MetricTerm[] {
  return def.terms.filter((t) => t.platform === platform);
}

/** Division with the unit's convention: a percent ratio is returned ×100; 0 when the denominator is 0. */
export function ratioValue(def: RatioDef, values: Record<string, number>): number {
  const d = values[def.denominator] ?? 0;
  if (!d) return 0;
  const v = (values[def.numerator] ?? 0) / d;
  return def.unit === "percent" ? v * 100 : v;
}

// ---------------------------------------------------------------------------
// Funnel → definitions
// ---------------------------------------------------------------------------

export interface FunnelField {
  field_id?: string; field_name?: string; is_dimension?: boolean; unit?: string;
  formula?: string | null; has_rules?: boolean; rules?: unknown;
  dependencies?: { id: string; name?: string }[];
}
export interface FunnelSkip { name: string; reason: string }
export interface FunnelConversion { definitions: DashboardDefinitions; skipped: FunnelSkip[]; partial: FunnelSkip[] }

const SOURCE_PLATFORM: Record<string, DefPlatform> = { adwords: "google", facebookads: "meta", tiktok: "tiktok" };
const OTHER_SOURCES: Record<string, string> = {
  linkedin_api: "LinkedIn", bing: "Microsoft Advertising", pinterest: "Pinterest", googleanalytics: "GA4", googlesheets: "Google Sheets",
  funnel_plan: "Funnel Plan (budgets)", hubspot_contacts: "HubSpot", instagraminsights: "Instagram organique", facebookpages: "Page Facebook",
  applesearchads_api: "Apple Search Ads", snapchat: "Snapchat", magento2: "Magento", linkedin_organic: "LinkedIn organique",
};
const FUNNEL_NAME_FIELD: Record<string, { field: NameField; platform?: DefPlatform }> = {
  campaign: { field: "campaign" },
  adGroup: { field: "adGroup" },
  ad: { field: "ad" },
  "adwords-campaign": { field: "campaign", platform: "google" },
  "adwords-ad_group_name": { field: "adGroup", platform: "google" },
  "facebookads-campaign_name": { field: "campaign", platform: "meta" },
  "facebookads-adset_name": { field: "adGroup", platform: "meta" },
  "facebookads-ad_name": { field: "ad", platform: "meta" },
  "tiktok-campaign_name": { field: "campaign", platform: "tiktok" },
  "tiktok-adgroup_name": { field: "adGroup", platform: "tiktok" },
  "tiktok-ad_name": { field: "ad", platform: "tiktok" },
};
const FUNNEL_OP: Record<string, TextOp> = {
  "=contains": "contains", "=icontains": "icontains", "=notcontains": "notcontains", "=noticontains": "noticontains",
  "=startswith": "startswith", "=istartswith": "istartswith", "=eq": "eq", "=match": "regex",
};
const NEGATIVE: ReadonlySet<TextOp> = new Set(["notcontains", "noticontains"]);

class Untranslatable extends Error {}
const sourceOf = (fieldId: string): string => fieldId.split(/[-:.]/)[0];

/** `{ "=or": [{"=icontains":"a"}, …] }` or a single test → TextTest[] (ANY). */
function funnelTests(node: unknown): TextTest[] {
  if (!isObj(node)) throw new Untranslatable("test illisible");
  if (Array.isArray(node["=or"])) return node["=or"].flatMap(funnelTests);
  const out: TextTest[] = [];
  for (const [k, v] of Object.entries(node)) {
    const op = FUNNEL_OP[k];
    if (!op || typeof v !== "string") throw new Untranslatable(`test « ${k} » non repris`);
    out.push({ op, value: v });
  }
  if (!out.length) throw new Untranslatable("test vide");
  // {"=notcontains":"a","=notcontains":"b"} cannot exist in JSON; several keys in one object mean AND in Funnel.
  if (out.length > 1) throw new Untranslatable("plusieurs tests dans une même condition");
  return out;
}

/** Google conversion actions designated by name or category (only meaningful in a metric). */
interface ActionTest { by: "name" | "category"; key: string; exact: boolean }
interface When {
  platform?: DefPlatform; other?: string; conditions: Condition[]; always: boolean; actions?: ActionTest[];
  /** Ad accounts the rule is narrowed to (dimensions only). */
  accounts?: string[];
  /** Tests on the Funnel data source's key (« adwords:<id> »), one list per condition, ANY inside — settled like `sources`. */
  sourceKeys?: string[][];
  /** Tests on the Funnel data source's name (one list per condition, ANY inside) — settled by `sourceApplies`. */
  sources?: TextTest[][];
}

/** What the conversion knows about the dashboard it converts for. */
export interface FunnelContext {
  /** Names of the Funnel data sources of the accounts bound to the dashboard, per platform. */
  sourceNames?: Partial<Record<DefPlatform, string[]>>;
  /**
   * The same, account by account. With it, a dimension's rule written for one data source becomes a rule
   * for that account's lines (instead of « always » as soon as one of the dashboard's accounts matches).
   */
  accounts?: Partial<Record<DefPlatform, Array<{ id: string; names: string[]; sourceKeys?: string[] }>>>;
  /** YYYY-MM-DD; rules dated in the past are settled against it (default: now). */
  today?: string;
}
let funnelCtx: FunnelContext = {};

/** A rule dropped on purpose because it is another account's or another period's — not worth a « partial » line. */
class NotForThisDashboard extends Error {}

/**
 * Funnel workspaces carry rules per data source (« when the source's name contains "Japan" »).
 * A dashboard reads known accounts: such a rule either always applies or never does.
 */
function sourceApplies(when: When, platform: DefPlatform | undefined): boolean {
  if (when.sourceKeys?.length) {
    const accounts = funnelCtx.accounts;
    if (!accounts) throw new Untranslatable("condition sur « sourceKey » non reprise");
    const keys = (platform ? accounts[platform] ?? [] : Object.values(accounts).flat()).flatMap((a) => a.sourceKeys ?? []);
    if (!when.sourceKeys.every((wanted) => wanted.some((k) => keys.includes(k)))) return false;
  }
  if (!when.sources?.length) return true;
  const known = funnelCtx.sourceNames;
  if (!known) throw new Untranslatable("condition sur « sourceName » non reprise");
  const names = platform ? known[platform] ?? [] : Object.values(known).flat();
  return when.sources.every((tests) => names.some((n) => tests.some((t) => testText(t, n))));
}
/**
 * For a dimension: which of the dashboard's accounts a per-source rule is about.
 * `all` = every account of the platform (no restriction needed); an empty list = none (the rule is another client's).
 */
function sourceAccounts(when: When, platform: DefPlatform | undefined): { all: boolean; ids: string[] } {
  if (!when.sources?.length && !when.sourceKeys?.length) return { all: true, ids: [] };
  const known = funnelCtx.accounts;
  if (!known) return { all: sourceApplies(when, platform), ids: [] };
  const list = platform ? known[platform] ?? [] : Object.values(known).flat();
  const hit = list.filter((a) =>
    (when.sources ?? []).every((tests) => a.names.some((n) => tests.some((t) => testText(t, n))))
    && (when.sourceKeys ?? []).every((wanted) => wanted.some((k) => (a.sourceKeys ?? []).includes(k))));
  return { all: hit.length > 0 && hit.length === list.length, ids: hit.map((a) => a.id) };
}

const FUNNEL_ACTION_FIELD: Record<string, "name" | "category"> = { "adwords-conversionName": "name", "adwords-conversionCategoryName": "category" };

/** `{"=icontains": "purchase"}`, `{"=eq": "Lead"}` or an `=or` of those → the actions meant. */
function funnelActionTests(by: "name" | "category", node: unknown): ActionTest[] {
  if (!isObj(node)) throw new Untranslatable("condition sur le nom de la conversion illisible");
  if (Array.isArray(node["=or"])) return node["=or"].flatMap((n) => funnelActionTests(by, n));
  const out: ActionTest[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (typeof v !== "string" || !v) throw new Untranslatable("condition sur le nom de la conversion illisible");
    if (k === "=icontains" || k === "=contains") out.push({ by, key: v, exact: false });
    else if (k === "=eq") out.push({ by, key: v, exact: true });
    else throw new Untranslatable(`condition « ${k} » sur le nom de la conversion non reprise`);
  }
  if (out.length !== 1) throw new Untranslatable("condition sur le nom de la conversion illisible");
  return out;
}

/** A Funnel `=when` → platform + name conditions. Throws on anything else (dates, other custom fields, …). */
function funnelWhen(node: unknown): When {
  if (node === true) return { conditions: [], always: true };
  if (!isObj(node)) throw new Untranslatable("condition illisible");
  const out: When = { conditions: [], always: false };
  const visit = (n: unknown) => {
    if (!isObj(n)) throw new Untranslatable("condition illisible");
    for (const [k, v] of Object.entries(n)) {
      if (k === "=and") { arr(v).forEach(visit); continue; }
      if (k === "=or") throw new Untranslatable("« ou » entre champs différents");
      if (k === "sourceType") {
        const src = isObj(v) && typeof v["=eq"] === "string" ? v["=eq"] : null;
        if (!src) throw new Untranslatable("condition sur le connecteur non reprise");
        if (SOURCE_PLATFORM[src]) out.platform = SOURCE_PLATFORM[src];
        else out.other = OTHER_SOURCES[src] ?? src;
        continue;
      }
      if (k === "sourceKey") {
        // « This data source » by its key: `{"=eq": "adwords:<id>"}`, or an `=or` of those.
        const keys = isObj(v) ? (Array.isArray(v["=or"]) ? v["=or"] : [v]).map((x) => (isObj(x) && typeof x["=eq"] === "string" ? x["=eq"] : null)) : [null];
        if (keys.some((x) => x === null)) throw new Untranslatable("condition sur « sourceKey » non reprise");
        out.sourceKeys = [...(out.sourceKeys ?? []), keys as string[]];
        continue;
      }
      if (k === "sourceName") {
        const tests = funnelTests(v);
        if (tests.length > 1 && tests.some((t) => NEGATIVE.has(t.op))) throw new Untranslatable("« ou » avec une négation");
        out.sources = [...(out.sources ?? []), tests];
        continue;
      }
      if (k === "date") {
        // « from 2025-10-01 » is always true once that day is behind us; « before 2025-10-01 » never is.
        const today = funnelCtx.today ?? new Date().toISOString().slice(0, 10);
        const entries = isObj(v) ? Object.entries(v) : [];
        if (entries.length !== 1 || typeof entries[0][1] !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(entries[0][1]) || entries[0][1].slice(0, 10) > today) throw new Untranslatable("condition sur « date » non reprise");
        const op = entries[0][0];
        if (op === "=gte" || op === "=gt") continue;
        if (op === "=lt" || op === "=lte") throw new NotForThisDashboard(`règle valable avant le ${entries[0][1].slice(0, 10)}`);
        throw new Untranslatable("condition sur « date » non reprise");
      }
      const actionBy = FUNNEL_ACTION_FIELD[k];
      if (actionBy) {
        out.platform = "google";
        out.actions = [...(out.actions ?? []), ...funnelActionTests(actionBy, v)];
        continue;
      }
      const name = FUNNEL_NAME_FIELD[k];
      if (!name) throw new Untranslatable(`condition sur « ${k} » non reprise`);
      if (name.platform) out.platform = name.platform;
      const tests = funnelTests(v);
      // « contains a OR notcontains b » is not expressible; a pure-negative OR is not ANY either.
      if (tests.length > 1 && tests.some((t) => NEGATIVE.has(t.op))) throw new Untranslatable("« ou » avec une négation");
      out.conditions.push({ field: name.field, any: tests });
    }
  };
  visit(node);
  return out;
}

const constantOf = (then: unknown): string | null => {
  const value = isObj(then) ? arr(then["=value"]) : [];
  const first = value[0];
  return value.length === 1 && isObj(first) && typeof first["=string"] === "string" ? first["=string"] : null;
};

/** `[{"=matchresult":"1"}, {"=textreplace":{"[":""}}]` → what to read in the name. */
const captureOf = (then: unknown): Capture | null => {
  const value = isObj(then) ? arr(then["=value"]) : [];
  const first = value[0];
  if (!isObj(first) || first["=matchresult"] === undefined) return null;
  const group = Number(first["=matchresult"]);
  if (!Number.isInteger(group) || group < 0) return null;
  const remove: string[] = [];
  for (const part of value.slice(1)) {
    const tr = isObj(part) && isObj(part["=textreplace"]) ? Object.entries(part["=textreplace"]) : null;
    if (!tr || tr.length !== 1 || tr[0][1] !== "") return null;
    remove.push(tr[0][0]);
  }
  return { group, ...(remove.length ? { remove } : {}) };
};

function funnelSegment(field: FunnelField, partial: FunnelSkip[]): SegmentDef {
  const name = field.field_name ?? "Segment";
  const rules: SegmentRule[] = [];
  let fallback: string | null = null;
  const dropped = new Set<string>();
  const walk = (node: unknown, outer: When) => {
    for (const branch of arr(isObj(node) ? node["=case"] : null)) {
      if (!isObj(branch)) continue;
      let when: When;
      try { when = funnelWhen(branch["=when"]); } catch (e) { if (!(e instanceof NotForThisDashboard)) dropped.add((e as Error).message); continue; }
      const merged: When = {
        platform: when.platform ?? outer.platform, other: when.other ?? outer.other,
        conditions: [...outer.conditions, ...when.conditions], always: outer.always && when.always,
        accounts: outer.accounts,
      };
      try {
        const about = sourceAccounts(when, merged.platform);
        if (!about.all && about.ids.length === 0) continue;
        if (!about.all) merged.accounts = merged.accounts ? merged.accounts.filter((a) => about.ids.includes(a)) : about.ids;
        if (merged.accounts && merged.accounts.length === 0) continue;
      } catch (e) { dropped.add((e as Error).message); continue; }
      if (merged.other) { dropped.add(`règles ${merged.other} (plateforme non reliée)`); continue; }
      if (when.actions) { dropped.add("condition sur le nom de la conversion dans une dimension"); continue; }
      const then = branch["=then"];
      if (isObj(then) && then["=case"]) { walk(then, merged); continue; }
      const value = constantOf(then);
      const capture = value === null ? captureOf(then) : null;
      if (capture && merged.conditions.some((c) => c.any.some((t) => t.op === "regex"))) {
        rules.push({ ...(merged.platform ? { platform: merged.platform } : {}), when: merged.conditions, value: "", capture, ...(merged.accounts ? { accounts: merged.accounts } : {}) });
        continue;
      }
      if (value === null) { dropped.add("valeur calculée (pas un texte fixe)"); continue; }
      if (!merged.conditions.length && !merged.platform && !merged.accounts) { fallback ??= value; continue; }
      rules.push({ ...(merged.platform ? { platform: merged.platform } : {}), when: merged.conditions, value, ...(merged.accounts ? { accounts: merged.accounts } : {}) });
    }
  };
  walk(field.rules, { conditions: [], always: true });
  if (!rules.length) throw new Untranslatable(dropped.size ? [...dropped].join(" ; ") : "aucune règle sur un nom de campagne, d'ensemble ou d'annonce");
  if (dropped.size) partial.push({ name, reason: [...dropped].join(" ; ") });
  return { id: slug(name), name, rules, fallback: fallback ?? "Autre" };
}

/** `adwords-conversions.123` → a term; null for anything that is not a platform event we read. */
function funnelTerm(id: string, labels: Map<string, string>): MetricTerm | null {
  const label = labels.get(id);
  const withLabel = (t: MetricTerm): MetricTerm => (label ? { ...t, label } : t);
  let m = /^adwords-(conversions|allConv)\.(\d+)$/.exec(id);
  // A per-action field of the reporting hub counts EVERY conversion of that action, secondary ones included
  // (checked on Vorwerk 2026-12-01: « Ventes » = 0 conversions but 470 « all conversions » on the lead account, 453 in the hub).
  if (m) return withLabel({ platform: "google", kind: "google_conversion", key: m[2], all: true });
  m = /^adwords-(allConvValue|totalConvValue|conversion_value|conversionValue)\.(\d+)$/.exec(id);
  if (m) return withLabel({ platform: "google", kind: "google_conversion_value", key: m[2], all: true });
  m = /^facebookads-(?:actions|conversions)\.(.+)$/.exec(id);
  if (m) return withLabel({ platform: "meta", kind: "meta_action", key: m[1] });
  m = /^facebookads-(?:action_values|conversion_values)\.(.+)$/.exec(id);
  if (m) return withLabel({ platform: "meta", kind: "meta_action_value", key: m[1] });
  m = /^tiktok-(.+)$/.exec(id);
  if (m) return withLabel({ platform: "tiktok", kind: "tiktok_field", key: m[1] });
  return null;
}

function funnelMetric(field: FunnelField, byId: Map<string, FunnelField>, partial: FunnelSkip[], depth = 0): MetricTerm[] {
  const name = field.field_name ?? "Métrique";
  const labels = new Map((field.dependencies ?? []).map((d) => [d.id, d.name ?? ""]));
  const terms: MetricTerm[] = [];
  const dropped = new Set<string>();
  const addId = (id: string, factor = 1) => {
    const term = funnelTerm(id, labels);
    if (term) { terms.push(factor !== 1 ? { ...term, factor } : term); return; }
    const nested = byId.get(id);
    if (nested?.rules && depth < 3) {
      for (const t of funnelMetric(nested, byId, [], depth + 1)) terms.push(factor !== 1 ? { ...t, factor: (t.factor ?? 1) * factor } : t);
      return;
    }
    const src = sourceOf(id);
    dropped.add(OTHER_SOURCES[src] ? `${OTHER_SOURCES[src]} (plateforme non reliée)` : `champ « ${labels.get(id) || id} » non repris`);
  };
  // `adwords-allConv` under a condition on the conversion's name → the actions so named.
  const GOOGLE_TOTALS: Record<string, { kind: TermKind; all: boolean }> = {
    "adwords-conversions": { kind: "google_conversion", all: false }, "adwords-allConv": { kind: "google_conversion", all: true },
    "adwords-totalConvValue": { kind: "google_conversion_value", all: false }, "adwords-conversion_value": { kind: "google_conversion_value", all: false },
    "adwords-allConvValue": { kind: "google_conversion_value", all: true },
  };
  const addValue = (then: unknown, actions?: ActionTest[]) => {
    const parts = isObj(then) && then["=value"] === undefined && then["=get"] !== undefined ? [then] : arr(isObj(then) ? then["=value"] : null);
    for (const part of parts) {
      if (!isObj(part)) continue;
      const get = part["=get"] ?? (isObj(part["=add"]) ? part["=add"]["=get"] : undefined);
      if (typeof get === "string" && actions) {
        const total = GOOGLE_TOTALS[get];
        if (!total) { dropped.add("condition sur le nom de la conversion avec un autre champ que les conversions"); continue; }
        for (const a of actions) terms.push({ platform: "google", kind: total.kind, key: a.key, by: a.by, ...(a.exact ? { exact: true } : {}), ...(total.all ? { all: true } : {}) });
        continue;
      }
      if (typeof get === "string") { addId(get); continue; }
      if (Array.isArray(part["=addall"])) { part["=addall"].forEach((id) => typeof id === "string" && addId(id)); continue; }
      const mult = part["=multiply"];
      if (isObj(mult) && typeof mult["=number"] === "number" && terms.length) {
        const last = terms[terms.length - 1];
        terms[terms.length - 1] = { ...last, factor: (last.factor ?? 1) * mult["=number"] };
        continue;
      }
      dropped.add("opération non reprise dans la formule");
    }
  };
  const walk = (node: unknown, outerPlatform?: DefPlatform) => {
    for (const branch of arr(isObj(node) ? node["=case"] : null)) {
      if (!isObj(branch)) continue;
      let when: When;
      try { when = funnelWhen(branch["=when"]); } catch (e) { if (!(e instanceof NotForThisDashboard)) dropped.add((e as Error).message); continue; }
      const platform = when.platform ?? outerPlatform;
      try { if (!sourceApplies(when, platform)) continue; } catch (e) { dropped.add((e as Error).message); continue; }
      if (when.other) { dropped.add(`${when.other} (plateforme non reliée)`); continue; }
      if (when.conditions.length) { dropped.add("condition sur un nom (campagne, annonce) dans une métrique"); continue; }
      const then = branch["=then"];
      if (isObj(then) && then["=case"]) {
        if (when.actions) dropped.add("condition sur le nom de la conversion au-dessus d'autres règles"); else walk(then, platform);
      } else addValue(then, when.actions);
    }
  };
  walk(field.rules);
  // The same event listed twice (Funnel repeats it per source) counts once.
  const unique = new Map<string, MetricTerm>();
  for (const t of terms) unique.set(`${t.kind}:${t.by ?? "id"}:${t.exact ? "=" : "~"}:${t.all ? "all" : "conv"}:${t.key}:${t.factor ?? 1}`, t);
  if (!unique.size) throw new Untranslatable(dropped.size ? [...dropped].join(" ; ") : "aucun événement Meta, Google ou TikTok");
  if (dropped.size && depth === 0) partial.push({ name, reason: [...dropped].join(" ; ") });
  return [...unique.values()];
}

const FUNNEL_BASE: Record<string, string> = { "common-cost": "cost", "common-clicks": "clicks", "common-impressions": "impressions" };

/**
 * Converts the custom fields of a Funnel workspace. `skipped` lists the fields
 * left out entirely, `partial` those converted with something missing (a
 * platform ImpulseMotion does not read, a rule it cannot express). With the
 * `context` of a dashboard, the rules written for one data source or one
 * period are settled: kept when they are this dashboard's, left out otherwise.
 */
export function fromFunnelFields(fields: FunnelField[], context: FunnelContext = {}): FunnelConversion {
  funnelCtx = context;
  try { return convertFunnelFields(fields); } finally { funnelCtx = {}; }
}

function convertFunnelFields(fields: FunnelField[]): FunnelConversion {
  const skipped: FunnelSkip[] = [];
  const partial: FunnelSkip[] = [];
  const byId = new Map(fields.filter((f) => f.field_id).map((f) => [f.field_id as string, f]));
  const segments: SegmentDef[] = [];
  const metrics: MetricDef[] = [];
  const metricIdOf = new Map<string, string>(Object.entries(FUNNEL_BASE));
  const pendingRatios: FunnelField[] = [];

  for (const f of fields) {
    const name = f.field_name ?? f.field_id ?? "?";
    try {
      if (f.is_dimension) {
        if (!f.rules) throw new Untranslatable("dimension sans règle");
        segments.push(funnelSegment(f, partial));
      } else if (f.rules) {
        const terms = funnelMetric(f, byId, partial);
        const id = slug(name);
        metrics.push({ id, name, unit: f.unit === "monetary" ? "money" : "number", terms });
        if (f.field_id) metricIdOf.set(f.field_id, id);
      } else if (f.formula) {
        pendingRatios.push(f);
      } else {
        throw new Untranslatable("ni règle ni formule");
      }
    } catch (e) {
      skipped.push({ name, reason: e instanceof Untranslatable ? e.message : "définition illisible" });
    }
  }

  const ratios: RatioDef[] = [];
  for (const f of pendingRatios) {
    const name = f.field_name ?? "?";
    const m = /^\s*'([^']+)'\s*\/\s*'([^']+)'\s*$/.exec(f.formula ?? "");
    const numerator = m ? metricIdOf.get(m[1]) : undefined;
    const denominator = m ? metricIdOf.get(m[2]) : undefined;
    if (!m) { skipped.push({ name, reason: "formule autre qu'une division simple" }); continue; }
    if (!numerator || !denominator) { skipped.push({ name, reason: "dépend d'un champ non repris" }); continue; }
    ratios.push({ id: slug(name), name, unit: f.unit === "monetary" ? "money" : f.unit === "percent" ? "percent" : "number", numerator, denominator });
  }

  return { definitions: parseDefinitions({ segments, metrics, ratios }), skipped, partial };
}

/**
 * Adds or replaces (same id) segments, metrics and ratios — what the copilot
 * proposes. `parseDefinitions` drops what it does not understand; here every
 * loss is an error, so that « appliqué » never hides a rule thrown away.
 * The linked accounts (extraAccounts) cannot be changed this way.
 */
export function mergeDefinitions(existing: DashboardDefinitions, patch: unknown): { definitions: DashboardDefinitions; problems: string[] } {
  const p = isObj(patch) ? patch : {};
  const problems: string[] = [];
  const lists = ["segments", "metrics", "ratios"] as const;
  const wanted = Object.fromEntries(lists.map((k) => [k, arr(p[k]).filter(isObj)])) as Record<(typeof lists)[number], Array<Record<string, unknown>>>;
  const merged: Record<string, unknown> = { ...existing };
  for (const k of lists) {
    for (const d of wanted[k]) if (typeof d.id !== "string" || slug(d.id) !== d.id) problems.push(`${k} : id requis en minuscules, chiffres et _ (« ${String(d.id ?? d.name ?? "?")} »)`);
    const ids = new Set(wanted[k].map((d) => d.id));
    merged[k] = [...(existing[k] as Array<{ id: string }>).filter((d) => !ids.has(d.id)), ...wanted[k]];
  }
  if (p.metaWindows !== undefined) merged.metaWindows = p.metaWindows;
  if (p.metaClicks !== undefined) merged.metaClicks = p.metaClicks;
  if (!lists.some((k) => wanted[k].length) && p.metaWindows === undefined && p.metaClicks === undefined) problems.push("rien à définir : segments, metrics, ratios, metaWindows ou metaClicks");
  const definitions = parseDefinitions(merged);
  const tests = (rules: unknown): number => arr(rules).filter(isObj).reduce((n, r) => n + 1 + arr(r.when).filter(isObj).reduce((m, c) => m + 1 + arr(c.any).length, 0), 0);
  for (const s of wanted.segments) {
    const got = definitions.segments.find((x) => x.id === s.id);
    if (!got) problems.push(`segment « ${String(s.id)} » refusé (nom manquant, ou ${MAX.segments} segments au plus)`);
    else if (!got.rules.length || tests(got.rules) !== tests(s.rules)) problems.push(`segment « ${got.name} » : règle illisible. Forme : { platform?, when: [{ field: ${NAME_FIELDS.join("|")}, any: [{ op: ${TEXT_OPS.join("|")}, value }] }], value }`);
  }
  for (const m of wanted.metrics) {
    const got = definitions.metrics.find((x) => x.id === m.id);
    if (!got || got.terms.length !== arr(m.terms).length) problems.push(`métrique « ${String(m.name ?? m.id)} » : terme illisible. Forme : { platform, kind: ${TERM_KINDS.join("|")}, key }`);
  }
  for (const r of wanted.ratios) if (!definitions.ratios.some((x) => x.id === r.id)) problems.push(`ratio « ${String(r.name ?? r.id)} » : numerator et denominator doivent être cost, clicks, impressions ou l'id d'une métrique définie`);
  for (const k of lists) for (const old of existing[k] as Array<{ id: string; name: string }>) if (!(definitions[k] as Array<{ id: string }>).some((d) => d.id === old.id)) problems.push(`« ${old.name} » serait perdu`);
  return { definitions, problems };
}
