import { describe, expect, it } from "vitest";
import { parseDefinitions } from "@/lib/dashboard-definitions";
import { evenRows, mainMetric, pageTemplate } from "@/lib/dashboard-page-templates";
import { validateWidgetConfig } from "@/lib/dashboard-types";

const defs = parseDefinitions({
  segments: [
    { name: "Creative", rules: [{ platform: "meta", when: [{ field: "ad", any: [{ op: "regex", value: "\\[(.*?)\\]" }] }], value: "", capture: { group: 1 } }] },
    { name: "Zone", rules: [{ when: [{ field: "campaign", any: [{ op: "contains", value: "NA" }] }], value: "NA" }] },
    { name: "Brand / Non-Brand", rules: [{ platform: "google", when: [], value: "Non-Brand" }] },
    { name: "Vide", rules: [] },
  ],
  metrics: [
    { name: "Engagements", terms: [{ platform: "meta", kind: "meta_action", key: "post_engagement" }] },
    { name: "Leads", terms: [{ platform: "meta", kind: "meta_action", key: "lead" }] },
  ],
  ratios: [
    { name: "CP Lead", unit: "money", numerator: "cost", denominator: "leads" },
    { name: "CR% Lead", unit: "percent", numerator: "leads", denominator: "clicks" },
  ],
});
const empty = parseDefinitions({});

describe("modèles de page", () => {
  it("GA4 : exige une propriété rattachée, donne des widgets valides", () => {
    expect(() => pageTemplate("ga4", { definitions: empty, hasGa4: false })).toThrow(/propriété GA4/);
    const page = pageTemplate("ga4", { definitions: empty, hasGa4: true });
    expect(page.widgets.length).toBeGreaterThan(8);
    for (const w of page.widgets) expect(() => validateWidgetConfig(w.type, w.config)).not.toThrow();
  });

  it("suivi hebdo : la métrique du rapport, ses ratios, trois courbes 8 semaines, un tableau par segment lisible", () => {
    expect(mainMetric(defs)?.id).toBe("leads");
    const page = pageTemplate("weekly", { definitions: defs, hasGa4: false });
    for (const w of page.widgets) expect(() => validateWidgetConfig(w.type, w.config)).not.toThrow();
    expect(page.widgets.filter((w) => w.type === "custom_kpi").map((w) => w.config.metric)).toEqual(["leads", "cp_lead", "cr_lead"]);
    expect(page.widgets.filter((w) => w.type === "custom_timeseries").map((w) => w.config)).toEqual([
      { metric: "cost", weeks: 8 }, { metric: "leads", weeks: 8 }, { metric: "cp_lead", weeks: 8 },
    ]);
    // « Creative » se lit dans le nom des annonces (pas encore lu par les tableaux), « Vide » n'a pas de règle.
    expect(page.widgets.filter((w) => w.type === "segment_table").map((w) => w.config)).toEqual([
      { segment: "brand_non_brand", metric: "leads" }, { segment: "zone", metric: "leads" },
    ]);
  });

  it("suivi hebdo : rien à construire sans définitions", () => {
    expect(() => pageTemplate("weekly", { definitions: empty, hasGa4: true })).toThrow(/définitions/);
  });

  it("page d'une plateforme : ses KPI, ses courbes, ses campagnes, et seulement ce qui la concerne", () => {
    expect(() => pageTemplate("google", { definitions: defs, hasGa4: false, platforms: { meta: true } })).toThrow(/Google Ads/);
    const meta = pageTemplate("meta", { definitions: defs, hasGa4: false, platforms: { meta: true } });
    for (const w of meta.widgets) expect(() => validateWidgetConfig(w.type, w.config)).not.toThrow();
    expect(meta.widgets.filter((w) => w.type !== "text").every((w) => w.config.platform === "meta")).toBe(true);
    expect(meta.widgets.filter((w) => w.type === "custom_kpi").map((w) => w.config.metric)).toEqual(["cost", "impressions", "clicks", "ctr", "cpc", "cpm", "leads", "cp_lead", "cr_lead"]);
    expect(meta.widgets.filter((w) => w.type === "segment_table").map((w) => w.config.segment)).toEqual(["by_campaign", "zone"]);
    // Google : « Leads » n'y compte rien (aucun événement Google), la page reste sur le trafic ; « Brand / Non-Brand » y a une règle.
    const google = pageTemplate("google", { definitions: defs, hasGa4: false, platforms: { google: true } });
    expect(google.widgets.filter((w) => w.type === "custom_kpi").map((w) => w.config.metric)).toEqual(["cost", "impressions", "clicks", "ctr", "cpc", "cpm"]);
    expect(google.widgets.filter((w) => w.type === "custom_timeseries").map((w) => w.config.metric)).toEqual(["cost", "clicks", "cpc"]);
    expect(google.widgets.filter((w) => w.type === "segment_table").map((w) => w.config.segment)).toEqual(["by_campaign", "zone"]);
  });

  it("les tuiles KPI ne laissent jamais de trou en fin de rangée", () => {
    const tile = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "custom_kpi" as const, title: String(i), width: "third" as const, config: {} }));
    expect(evenRows(tile(6)).map((t) => t.width)).toEqual(Array(6).fill("third"));
    expect(evenRows(tile(5)).map((t) => t.width)).toEqual(["third", "third", "third", "half", "half"]);
    expect(evenRows(tile(4)).map((t) => t.width)).toEqual(["third", "third", "third", "full"]);
  });
});
