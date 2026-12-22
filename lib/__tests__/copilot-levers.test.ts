import { describe, it, expect } from "vitest";
import { baseFigures, chooseLines } from "@/lib/ad-figures";
import { validateWidgetConfig as check } from "@/lib/dashboard-types";
import { EMPTY_DEFINITIONS, mergeDefinitions } from "@/lib/dashboard-definitions";
import { segmentLines, type CustomRow } from "@/lib/dashboard-custom";
import { extractProposals, proposalProblem } from "@/lib/dashboard-proposals";
import { buildCopilotTurnContext, copilotSessionKey, parseCopilotView } from "@/lib/dashboard-copilot";

describe("créas avec leurs KPI", () => {
  it("garde les KPI, la taille, le tri et les filtres demandés", () => {
    const cfg = { limit: 8, metrics: ["spend", "conversions", "cpa"], size: "large", sort: "cpa", include: ["Leadform"], minSpend: 20, labels: { cpa: "CPL" }, conversionEvent: "lead" };
    expect(check("top_creatives", cfg)).toEqual(cfg);
    expect(check("top_creatives", { limit: 4 })).toEqual({ limit: 4 });
    expect(check("top_creatives", { ...cfg, include: [], size: "", sort: "" })).not.toHaveProperty("include");
  });
  it("refuse un KPI inconnu en donnant la liste, au lieu de l'ignorer", () => {
    expect(() => check("top_creatives", { metrics: ["cpl"] })).toThrow(/cpl.*conversions/);
    expect(() => check("top_creatives", { size: "xl" })).toThrow(/size/);
  });
});

describe("lignes d'un tableau", () => {
  const line = (name: string, spend: number, conversions: number) => ({ names: [name], figures: baseFigures({ spend, impressions: 1000, clicks: 10, conversions, revenue: null }) });
  const lines = [line("Brand", 100, 2), line("ia_search_generic", 0, 0), line("Leadform", 50, 10), line("Noto", 80, 0)];
  it("masque les lignes à 0 €, retire une campagne, trie au moins cher", () => {
    expect(chooseLines(lines, { minSpend: 0.01, sort: "cpa" }).map((l) => l.names[0])).toEqual(["Leadform", "Brand", "Noto"]);
    expect(chooseLines(lines, { exclude: ["IA_search"] })).toHaveLength(3);
    expect(chooseLines(lines, {})).toEqual(lines);
  });
  it("un coût sans conversion n'est pas 0", () => { expect(lines[3].figures.cpa).toBeNull(); });
  it("choisit les colonnes d'un tableau de campagnes", () => {
    expect(check("table", { kind: "campaigns", source: "meta", columns: ["spend", "conversions", "cpa"] })).toMatchObject({ columns: ["spend", "conversions", "cpa"] });
    expect(() => check("table", { kind: "keywords", source: "google", columns: ["cpa"] })).toThrow();
  });
});

const PATCH = {
  segments: [{ id: "concours", name: "Concours", rules: [{ when: [{ field: "adGroup", any: [{ op: "icontains", value: "sésame" }] }], value: "Sésame" }], fallback: "Autre" }],
  metrics: [{ id: "nl", name: "NL", unit: "number", terms: [{ platform: "meta", kind: "meta_action", key: "lead" }] }],
  ratios: [{ id: "cp_nl", name: "CP-NL", unit: "money", numerator: "cost", denominator: "nl" }],
};

describe("définitions proposées par le copilote", () => {
  it("ajoute, remplace par id et garde le reste", () => {
    const first = mergeDefinitions(EMPTY_DEFINITIONS, PATCH);
    expect(first.problems).toEqual([]);
    const second = mergeDefinitions({ ...first.definitions, extraAccounts: { meta: ["123456"] } }, { segments: [{ ...PATCH.segments[0], name: "Épreuve" }], extraAccounts: { meta: ["999999"] } });
    expect(second.problems).toEqual([]);
    expect(second.definitions.segments.map((s) => s.name)).toEqual(["Épreuve"]);
    expect(second.definitions.ratios).toHaveLength(1);
    expect(second.definitions.extraAccounts).toEqual({ meta: ["123456"] });
  });
  it("dit ce qui est illisible au lieu de le perdre", () => {
    const bad = (p: unknown) => mergeDefinitions(EMPTY_DEFINITIONS, p).problems.join();
    expect(bad({ segments: [{ ...PATCH.segments[0], rules: [{ when: [{ field: "adset", any: [{ op: "icontains", value: "x" }] }], value: "X" }] }] })).toContain("règle illisible");
    expect(bad({ metrics: [{ id: "nl", name: "NL", terms: [{ platform: "google", kind: "meta_action", key: "lead" }] }] })).toContain("terme illisible");
    expect(bad({ ratios: PATCH.ratios })).toContain("CP-NL");
    expect(bad({ segments: [{ ...PATCH.segments[0], id: "Mon Concours" }] })).toContain("id requis");
    expect(bad({})).toContain("rien à définir");
  });
});

describe("tableau par segment à colonnes choisies", () => {
  const { definitions: defs } = mergeDefinitions(EMPTY_DEFINITIONS, PATCH);
  const row = (campaign: string, adGroup: string, cost: number, lead: number): CustomRow => ({ platform: "meta", campaign, adGroup, cost, clicks: 10, impressions: 1000, conversions: 0, events: { "meta_action:lead": lead } });
  const first = (r: CustomRow) => r.campaign;
  it("campagne puis ensemble, métriques personnalisées, écarts et total complet", () => {
    const cur = [row("A", "a1", 10, 2), row("B", "b1", 30, 3), row("A", "a2", 50, 0), row("C", "c1", 0, 0)];
    const t = segmentLines(cur, [row("A", "a1", 20, 1)], { defs, metric: null, first, second: (r) => r.adGroup ?? "", columns: ["cost", "nl", "cp_nl"], minSpend: 0.01, limit: 2 });
    expect(t.rows.map((r) => [r.platform, r.second, r.cost, r.nl, r.cp_nl])).toEqual([["A", "a2", 50, 0, null], ["A", "a1", 10, 2, 5], ["Total", "", 90, 5, 18]]);
    expect(t.rows[1]).toMatchObject({ costDeltaPct: -50, nlDeltaPct: 100 });
    expect(t.hiddenRows).toBe(1);
  });
  it("valide thenBy, columns et minSpend", () => {
    expect(check("segment_table", { segment: "by_campaign", thenBy: "by_ad_group", columns: ["cost", "nl"], minSpend: 1 })).toEqual({ segment: "by_campaign", thenBy: "by_ad_group", columns: ["cost", "nl"], minSpend: 1 });
    expect(() => check("segment_table", { segment: "by_ad", thenBy: "by_ad" })).toThrow();
  });
});

describe("propositions et état", () => {
  it("accepte un widget d'une autre page, les pages et les définitions", () => {
    const known = [{ id: "w9", type: "kpi", title: "ROAS", config: { metric: "roas", source: "meta" } }];
    expect(proposalProblem({ action: "update_widget", widgetId: "w9", config: { metric: "cpa" } }, known)).toBeNull();
    expect(proposalProblem({ action: "update_widget", widgetId: "w0" }, known)).toContain("introuvable");
    expect(proposalProblem({ action: "add_page", name: "Meta", widgets: [{ type: "top_creatives", config: { metrics: ["cpl"] } }] }, known)).toContain("cpl");
    expect(proposalProblem({ action: "set_definitions", ...PATCH }, known)).toBeNull();
    expect(extractProposals("ok\n```action\n{\"action\":\"add_page\",\"name\":\"Meta\"}\n```\n```\ntexte\n```", 3)).toEqual([{ key: "3-0", action: { action: "add_page", name: "Meta" } }]);
  });
  it("donne au copilote la page, les erreurs, les définitions et les actions de conversion", () => {
    const view = parseCopilotView({ since: "2026-12-14", until: "2026-12-20", pageId: "p1", issues: [{ id: "w1", error: "Aucun compte" }, { id: "x y", error: "non" }] });
    const state = buildCopilotTurnContext({
      id: "d", name: "Fepem", metaAccountId: "1", googleCustomerId: null, widgets: [], pages: [{ id: "p1", name: "Meta", position: 0 }], view,
      definitions: mergeDefinitions(EMPTY_DEFINITIONS, PATCH).definitions, conversions: { metaActions: [{ actionType: "lead", label: "Leads" }], googleActions: [] },
    });
    for (const x of ['page "Meta" (pageId=p1)', "w1 : Aucun compte", '"id":"concours"', "lead (Leads)"]) expect(state).toContain(x);
    expect(state).not.toContain("x y");
    expect(parseCopilotView({ since: "hier" })).toBeNull();
    expect(copilotSessionKey("d", "u")).toMatch(/^copilot:d:u:r\d+$/);
  });
});
