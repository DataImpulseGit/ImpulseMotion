import { describe, expect, it } from "vitest";
import { parseDefinitions } from "@/lib/dashboard-definitions";
import {
  aggregateBy, aggregateBySegment, BUILTIN_RATIOS, BUILTIN_SEGMENTS, conversionActionId, filterRows, levelNeeded, monthRange, ownPeriod, weeksOf, customFields, customSeries, customTotals, customValue, googleCustomDays, googleCustomRows, metaCustomDays, metaCustomRows, metricPlatforms, metricValue, seriesFields, tiktokCustomDays, tiktokCustomRows, tiktokFieldIsRead, weekStart, weeksRange,
} from "@/lib/dashboard-custom";
import { validateWidgetConfig } from "@/lib/dashboard-types";

const defs = parseDefinitions({
  segments: [{ name: "Zone", fallback: "Undefined", rules: [
    { platform: "google", when: [{ field: "adGroup", any: [{ op: "contains", value: "BRZ" }] }], value: "LATAM" },
    { when: [{ field: "campaign", any: [{ op: "contains", value: "NA " }] }], value: "NA" },
    { when: [{ field: "campaign", any: [{ op: "contains", value: "FR " }] }], value: "FR" },
  ] }],
  metrics: [{ name: "Leads", terms: [
    { platform: "google", kind: "google_conversion", key: "18248083" },
    { platform: "google", kind: "google_conversion", key: "370385645" },
    { platform: "meta", kind: "meta_action", key: "onsite_conversion.lead_grouped" },
  ] }],
  ratios: [{ name: "CP Lead", unit: "money", numerator: "cost", denominator: "leads" }, { name: "CR% Lead", unit: "percent", numerator: "leads", denominator: "clicks" }],
});

const camp = (id: string, name: string) => ({ resourceName: `customers/1/campaigns/${id}`, id, name });
const google = googleCustomRows(
  [
    { campaign: camp("1", "IA - NA - Search"), adGroup: { id: "10", name: "Generic" }, metrics: { costMicros: "100000000", clicks: "50", impressions: "1000", conversions: 4 } },
    { campaign: camp("1", "IA - NA - Search"), adGroup: { id: "11", name: "BRZ - Generic" }, metrics: { costMicros: "40000000", clicks: "20", impressions: "400", conversions: 1 } },
    { campaign: camp("2", "IA - FR - PMax"), metrics: { cost_micros: 60000000, clicks: 30, impressions: 600, conversions: 2 } },
  ],
  [
    { campaign: camp("1", "IA - NA - Search"), adGroup: { id: "10" }, metrics: { conversions: 3, conversionsValue: 300 }, segments: { conversionAction: "customers/1/conversionActions/18248083" } },
    { campaign: camp("1", "IA - NA - Search"), adGroup: { id: "10" }, metrics: { conversions: 1 }, segments: { conversionAction: "customers/1/conversionActions/999" } },
    { campaign: camp("1", "IA - NA - Search"), adGroup: { id: "11" }, metrics: { conversions: 1 }, segments: { conversion_action: "customers/1/conversionActions/370385645" } },
    { campaign: camp("2", "IA - FR - PMax"), metrics: { conversions: 0.5 }, segments: { conversionAction: "customers/1/conversionActions/18248083" } },
  ],
);
const meta = metaCustomRows(
  [{ campaign_name: "NA Prospecting", spend: "20", clicks: "100", impressions: "5000", actions: [{ action_type: "onsite_conversion.lead_grouped", value: "2" }, { action_type: "link_click", value: "90" }] }],
  () => 7,
);
const rows = [...google, ...meta];

describe("lecture des lignes", () => {
  it("assemble les lignes Google et leurs conversions par action", () => {
    expect(google).toHaveLength(3);
    expect(google[0]).toMatchObject({ platform: "google", campaign: "IA - NA - Search", adGroup: "Generic", cost: 100, clicks: 50, impressions: 1000, conversions: 4 });
    expect(google[0].events).toEqual({ "google_conversion:18248083": 3, "google_conversion_value:18248083": 300, "google_conversion:999": 1, "google_conversion_value:999": 0 });
    expect(google[2].adGroup).toBeNull();
    expect(conversionActionId("customers/1/conversionActions/42")).toBe("42");
  });
  it("lit les actions Meta et la conversion du compte", () => {
    expect(meta[0]).toMatchObject({ platform: "meta", cost: 20, conversions: 7 });
    expect(meta[0].events["meta_action:onsite_conversion.lead_grouped"]).toBe(2);
  });
});

describe("métriques personnalisées", () => {
  it("ne compte que les événements choisis, par plateforme", () => {
    const leads = defs.metrics[0];
    expect(metricValue(leads, google[0])).toBe(3); // action 999 is not a lead
    expect(metricValue(leads, google[1])).toBe(1);
    expect(metricValue(leads, meta[0])).toBe(2);
  });
  it("totalise et calcule les ratios", () => {
    const t = customTotals(rows, defs);
    expect(t).toMatchObject({ cost: 220, clicks: 200, impressions: 7000, leads: 6.5 });
    expect(customValue("leads", defs, t)).toEqual({ field: { id: "leads", name: "Leads", unit: "number", kind: "metric" }, value: 6.5 });
    expect(customValue("cp_lead", defs, t)?.value).toBeCloseTo(220 / 6.5);
    expect(customValue("cr_lead", defs, t)?.value).toBeCloseTo(3.25);
    expect(customValue("cost", defs, t)?.field.name).toBe("Dépenses");
    expect(customValue("inconnu", defs, t)).toBeNull();
  });
  it("liste les champs et les plateformes lues", () => {
    expect(customFields(defs).map((f) => f.id)).toEqual(["leads", "cp_lead", "cr_lead"]);
    expect(metricPlatforms("cp_lead", defs).sort()).toEqual(["google", "meta"]);
  });
});

describe("tableau par segment", () => {
  it("range chaque ligne dans sa valeur, avec la métrique choisie", () => {
    const by = aggregateBySegment(rows, defs.segments[0], defs.metrics[0]);
    expect(by.get("LATAM")).toEqual({ cost: 40, impressions: 400, clicks: 20, conversions: 1 });
    expect(by.get("NA")).toEqual({ cost: 120, impressions: 6000, clicks: 150, conversions: 5 });
    expect(by.get("FR")).toEqual({ cost: 60, impressions: 600, clicks: 30, conversions: 0.5 });
  });
  it("sans métrique, prend les conversions de la plateforme", () => {
    const by = aggregateBySegment(rows, defs.segments[0], null);
    expect(by.get("NA")?.conversions).toBe(11);
  });
});

describe("configuration des widgets", () => {
  it("exige des identifiants bien formés", () => {
    expect(validateWidgetConfig("segment_table", { segment: "zone", metric: "leads" })).toEqual({ segment: "zone", metric: "leads" });
    expect(validateWidgetConfig("segment_table", { segment: "zone", metric: "" })).toEqual({ segment: "zone" });
    expect(() => validateWidgetConfig("segment_table", { segment: "Zone v3" })).toThrow(/segment requis/);
    expect(validateWidgetConfig("custom_kpi", { metric: "cp_lead" })).toEqual({ metric: "cp_lead" });
    expect(() => validateWidgetConfig("custom_kpi", {})).toThrow(/metric requis/);
  });
  it("courbe personnalisée : par jour sans weeks, par semaine avec un nombre de semaines permis", () => {
    expect(validateWidgetConfig("custom_timeseries", { metric: "leads" })).toEqual({ metric: "leads" });
    expect(validateWidgetConfig("custom_timeseries", { metric: "cost", weeks: 0 })).toEqual({ metric: "cost" });
    expect(validateWidgetConfig("custom_timeseries", { metric: "cp_lead", weeks: 8 })).toEqual({ metric: "cp_lead", weeks: 8 });
    expect(() => validateWidgetConfig("custom_timeseries", { metric: "leads", weeks: 7 })).toThrow(/weeks invalide/);
    expect(() => validateWidgetConfig("custom_timeseries", {})).toThrow(/metric requis/);
  });
});

describe("séries dans le temps", () => {
  const seriesDefs = parseDefinitions({
    metrics: [{ id: "leads", name: "Leads", terms: [
      { platform: "google", kind: "google_conversion", key: "111" },
      { platform: "meta", kind: "meta_action", key: "lead" },
    ] }],
    ratios: [{ id: "cp_lead", name: "CP Lead", unit: "money", numerator: "cost", denominator: "leads" }],
  });
  const days = [
    ...googleCustomDays(
      [
        { segments: { date: "2026-11-16" }, metrics: { costMicros: "100000000", clicks: "10", impressions: "100" } },
        { segments: { date: "2026-11-23" }, metrics: { cost_micros: 300000000, clicks: 30, impressions: 300 } },
        { segments: { date: "2026-11-29" }, metrics: { costMicros: "100000000", clicks: "5", impressions: "50" } },
      ],
      [
        { segments: { date: "2026-11-23", conversionAction: "customers/1/conversionActions/111" }, metrics: { conversions: 3 } },
        { segments: { date: "2026-11-23", conversionAction: "customers/1/conversionActions/999" }, metrics: { conversions: 40 } },
        { segments: { date: "2026-11-29", conversion_action: "customers/1/conversionActions/111" }, metrics: { conversions: "1" } },
      ],
    ),
    ...metaCustomDays([
      { date_start: "2026-11-24", spend: "100", clicks: "20", impressions: "2000", actions: [{ action_type: "lead", value: "1" }, { action_type: "link_click", value: "18" }] },
      { date_start: "2026-11-10", spend: "999", clicks: "1", impressions: "1" },
    ]),
  ];

  it("la semaine commence le lundi", () => {
    expect(weekStart("2026-11-29")).toBe("2026-11-23");
    expect(weekStart("2026-11-23")).toBe("2026-11-23");
    expect(weekStart("2026-12-01")).toBe("2026-11-30");
    expect(weeksRange("2026-11-29", 8)).toEqual({ since: "2026-10-05", until: "2026-11-29" });
    expect(weeksRange("2026-11-25", 1)).toEqual({ since: "2026-11-23", until: "2026-11-25" });
  });

  it("par semaine : une valeur par lundi, les semaines vides à 0, rien hors de la plage", () => {
    const s = customSeries(days, seriesDefs, "leads", weeksRange("2026-11-29", 2), "week");
    expect(s?.points).toEqual([{ date: "2026-11-16", value: 0 }, { date: "2026-11-23", value: 5 }]);
    expect(customSeries(days, seriesDefs, "cost", weeksRange("2026-11-29", 2), "week")?.points)
      .toEqual([{ date: "2026-11-16", value: 100 }, { date: "2026-11-23", value: 500 }]);
  });

  it("un ratio se calcule sur les sommes de la semaine, pas en moyenne des jours", () => {
    const s = customSeries(days, seriesDefs, "cp_lead", weeksRange("2026-11-29", 2), "week");
    expect(s?.field).toMatchObject({ name: "CP Lead", unit: "money", kind: "ratio" });
    expect(s?.points).toEqual([{ date: "2026-11-16", value: 0 }, { date: "2026-11-23", value: 100 }]);
  });

  it("par jour : tous les jours de la période, même sans diffusion", () => {
    const s = customSeries(days, seriesDefs, "leads", { since: "2026-11-23", until: "2026-11-25" }, "day");
    expect(s?.points).toEqual([{ date: "2026-11-23", value: 3 }, { date: "2026-11-24", value: 1 }, { date: "2026-11-25", value: 0 }]);
  });

  it("identifiant inconnu ou plage à l'envers : rien", () => {
    expect(customSeries(days, seriesDefs, "inconnu", { since: "2026-11-23", until: "2026-11-25" }, "day")).toBeNull();
    expect(customSeries(days, seriesDefs, "leads", { since: "2026-11-25", until: "2026-11-23" }, "day")).toBeNull();
  });

  it("propose les métriques, les ratios puis les mesures de base", () => {
    expect(seriesFields(seriesDefs).map((f) => f.id)).toEqual(["leads", "cp_lead", "cost", "clicks", "impressions", "ctr", "cpc", "cpm"]);
  });
});

describe("actions de conversion Google désignées par nom ou catégorie", () => {
  const named = parseDefinitions({ metrics: [
    { id: "atc", name: "Ajouts au panier", terms: [
      { platform: "google", kind: "google_conversion", key: "add to cart", by: "name", all: true },
      { platform: "google", kind: "google_conversion", key: "cart", by: "name", all: true },
    ] },
    { id: "achats", name: "Achats", terms: [{ platform: "google", kind: "google_conversion", key: "purchase", by: "category" }] },
    { id: "ca", name: "CA", unit: "money", terms: [{ platform: "google", kind: "google_conversion_value", key: "PURCHASE", by: "category", all: true }] },
    { id: "exact", name: "Exact", terms: [{ platform: "google", kind: "google_conversion", key: "achat site", by: "name", exact: true }] },
    { id: "parid", name: "Par id", terms: [{ platform: "google", kind: "google_conversion", key: "2", all: true }, { platform: "google", kind: "google_conversion", key: "1" }] },
  ] });
  const action = (id: string, name: string, category: string, conv: number, value: number, all: number, allValue: number) => ({
    campaign: camp("1", "C"), segments: { conversionAction: `customers/1/conversionActions/${id}`, conversionActionName: name, conversionActionCategory: category },
    metrics: { conversions: conv, conversionsValue: value, allConversions: all, allConversionsValue: allValue },
  });
  const [row] = googleCustomRows(
    [{ campaign: camp("1", "C"), metrics: { costMicros: "1000000", clicks: 1, impressions: 1, conversions: 3 } }],
    [action("1", "Achat site", "PURCHASE", 2, 200, 3, 310), action("2", "GA4 - Add to Cart", "ADD_TO_CART", 0, 0, 12, 0), action("3", "Achat site (app)", "PURCHASE", 1, 80, 1, 80)],
  );

  it("compte chaque action une seule fois, même nommée par deux termes", () => {
    expect(metricValue(named.metrics[0], row)).toBe(12);
  });
  it("catégorie : sans tenir compte de la casse ; « conversions » ou « toutes les conversions » selon le terme", () => {
    expect(metricValue(named.metrics[1], row)).toBe(3);
    expect(metricValue(named.metrics[2], row)).toBe(390);
  });
  it("nom exact : pas les noms qui le contiennent", () => {
    expect(metricValue(named.metrics[3], row)).toBe(2);
  });
  it("par identifiant : all lit toutes les conversions, sinon le comportement d'avant", () => {
    expect(metricValue(named.metrics[4], row)).toBe(14);
  });
  it("par jour aussi", () => {
    const days = googleCustomDays([], [{ ...action("2", "GA4 - Add to Cart", "ADD_TO_CART", 0, 0, 5, 0), segments: { date: "2026-11-23", conversionAction: "customers/1/conversionActions/2", conversionActionName: "GA4 - Add to Cart" } }]);
    expect(customSeries(days, named, "atc", { since: "2026-11-23", until: "2026-11-23" }, "day")?.points).toEqual([{ date: "2026-11-23", value: 5 }]);
  });
});

describe("TikTok dans les métriques personnalisées", () => {
  const tk = parseDefinitions({
    segments: [{ name: "Zone", rules: [{ when: [{ field: "campaign", any: [{ op: "contains", value: "FR" }] }], value: "FR" }] }],
    metrics: [
      { id: "achats", name: "Achats", terms: [{ platform: "tiktok", kind: "tiktok_field", key: "complete_payment" }, { platform: "meta", kind: "meta_action", key: "purchase" }] },
      { id: "leads", name: "Leads", terms: [{ platform: "tiktok", kind: "tiktok_field", key: "form" }] },
    ],
  });
  const stats = { spend: 50, impressions: 1000, clicks: 20, conversions: 4, purchases: 3, purchaseValue: 210, videoViews: 400, videoViews2s: 300, videoP100: 40 };
  it("lit les champs connus sous leurs deux noms, compte zéro pour un champ pas encore lu", () => {
    const rows = tiktokCustomRows([{ name: "IA - FR - Spark", ...stats }]);
    expect(metricValue(tk.metrics[0], rows[0])).toBe(3);
    expect(metricValue(tk.metrics[1], rows[0])).toBe(0);
    expect(tiktokFieldIsRead("total_purchase")).toBe(true);
    expect(tiktokFieldIsRead("form")).toBe(true);
    expect(tiktokFieldIsRead("profile_visits")).toBe(false);
    expect(metricValue(tk.metrics[1], tiktokCustomRows([{ name: "Lead gen", ...stats, forms: 6 }])[0])).toBe(6);
    expect(aggregateBySegment(rows, tk.segments[0], tk.metrics[0]).get("FR")).toEqual({ cost: 50, impressions: 1000, clicks: 20, conversions: 3 });
  });
  it("par jour, avec les autres plateformes", () => {
    const days = [...tiktokCustomDays([{ date: "2026-11-23", ...stats }, { ...stats }]), ...metaCustomDays([{ date_start: "2026-11-23", spend: "10", clicks: "1", impressions: "10", actions: [{ action_type: "purchase", value: "2" }] }])];
    expect(days).toHaveLength(2);
    expect(customSeries(days, tk, "achats", { since: "2026-11-23", until: "2026-11-23" }, "day")?.points).toEqual([{ date: "2026-11-23", value: 5 }]);
    expect(customSeries(days, tk, "cost", { since: "2026-11-23", until: "2026-11-23" }, "day")?.points).toEqual([{ date: "2026-11-23", value: 60 }]);
  });
});

describe("Meta comme dans les rapports hebdo", () => {
  const insight = {
    campaign_name: "C", spend: "50", clicks: "400", impressions: "9000",
    actions: [{ action_type: "link_click", value: "250", "7d_click": "250" }, { action_type: "purchase", value: "18", "7d_click": "18", "1d_view": "20", "1d_click": "7" }],
    action_values: [{ action_type: "purchase", value: "1821", "7d_click": "1821", "1d_view": "1058.84" }],
  };
  it("les clics : tous par défaut, ceux sur le lien quand le dashboard le demande", () => {
    expect(metaCustomRows([insight], () => 0)[0].clicks).toBe(400);
    const link = { linkClicks: true };
    expect(metaCustomRows([insight], () => 0, link)[0].clicks).toBe(250);
    expect(metaCustomRows([{ ...insight, inline_link_clicks: "251" }], () => 0, link)[0].clicks).toBe(251);
    expect(metaCustomRows([{ campaign_name: "C", spend: "1", clicks: "9", impressions: "10" }], () => 0, link)[0].clicks).toBe(0);
    expect(metaCustomDays([{ ...insight, date_start: "2026-11-23" }], link)[0].clicks).toBe(250);
    expect(metaCustomDays([{ ...insight, date_start: "2026-11-23" }])[0].clicks).toBe(400);
  });
  it("sans fenêtre : le chiffre de Meta ; avec : la somme des fenêtres demandées", () => {
    expect(metaCustomRows([insight], () => 0)[0].events["meta_action:purchase"]).toBe(18);
    const both = metaCustomRows([insight], () => 0, { windows: ["7d_click", "1d_view"] })[0].events;
    expect(both["meta_action:purchase"]).toBe(38);
    expect(both["meta_action_value:purchase"]).toBeCloseTo(2879.84, 2);
    expect(metaCustomDays([{ ...insight, date_start: "2026-11-23" }], { windows: ["1d_click"] })[0].events["meta_action:purchase"]).toBe(7);
  });
});

describe("regroupements et taux fournis d'office", () => {
  it("par campagne et par plateforme, sans rien définir", () => {
    const byCampaign = aggregateBy(rows, BUILTIN_SEGMENTS.by_campaign.keyOf, null);
    expect(byCampaign.get("IA - NA - Search")).toMatchObject({ cost: 140, clicks: 70 });
    const byPlatform = aggregateBy(rows, BUILTIN_SEGMENTS.by_platform.keyOf, defs.metrics[0]);
    expect([...byPlatform.keys()].sort()).toEqual(["Google", "Meta"]);
    expect(byPlatform.get("Meta")).toMatchObject({ cost: 20, conversions: 2 });
  });
  it("CTR, CPC, CPM ; le ratio du dashboard qui porte le même nom l'emporte", () => {
    const totals = { cost: 200, clicks: 100, impressions: 20000, leads: 4 };
    expect(customValue("ctr", defs, totals)?.value).toBe(0.5);
    expect(customValue("cpc", defs, totals)?.value).toBe(2);
    expect(customValue("cpm", defs, totals)?.value).toBe(10);
    expect(BUILTIN_RATIOS.cpc.of({ cost: 5, clicks: 0, impressions: 0 })).toBe(0);
    const own = parseDefinitions({ ratios: [{ id: "cpc", name: "CPC maison", unit: "money", numerator: "cost", denominator: "impressions" }] });
    expect(customValue("cpc", own, totals)).toMatchObject({ field: { name: "CPC maison" }, value: 0.01 });
    expect(validateWidgetConfig("custom_kpi", { metric: "ctr", platform: "google" })).toEqual({ metric: "ctr", platform: "google" });
    expect(validateWidgetConfig("segment_table", { segment: "by_campaign", platform: "", limit: 25 })).toEqual({ segment: "by_campaign", limit: 25 });
    expect(() => validateWidgetConfig("custom_timeseries", { metric: "cost", platform: "linkedin" })).toThrow(/platform invalide/);
  });
});

describe("filtres de lignes et périodes", () => {
  it("garde les lignes qui passent toutes les conditions, par segment, campagne ou plateforme", () => {
    expect(filterRows(rows, undefined, defs)).toBe(rows);
    expect(filterRows(rows, [{ by: "zone", op: "eq", values: ["na"] }], defs).map((r) => r.campaign)).toEqual(["IA - NA - Search", "NA Prospecting"]);
    expect(filterRows(rows, [{ by: "zone", op: "eq", values: ["NA", "FR"], exclude: true }], defs).map((r) => r.adGroup)).toEqual(["BRZ - Generic"]);
    expect(filterRows(rows, [{ by: "by_campaign", op: "contains", values: ["pmax"] }], defs)).toHaveLength(1);
    expect(filterRows(rows, [{ by: "by_platform", op: "eq", values: ["Meta"] }, { by: "by_campaign", op: "starts", values: ["na "] }], defs)).toHaveLength(1);
    expect(() => filterRows(rows, [{ by: "inconnu", op: "eq", values: ["x"] }], defs)).toThrow(/introuvable/);
  });
  it("ce mois, et les semaines d'une plage", () => {
    expect(monthRange("2026-11-29")).toEqual({ since: "2026-11-01", until: "2026-11-29" });
    expect(weeksOf({ since: "2026-11-16", until: "2026-11-29" })).toEqual([{ since: "2026-11-16", until: "2026-11-22" }, { since: "2026-11-23", until: "2026-11-29" }]);
    expect(weeksOf({ since: "2026-11-18", until: "2026-11-24" })).toEqual([{ since: "2026-11-18", until: "2026-11-22" }, { since: "2026-11-23", until: "2026-11-24" }]);
  });
  it("configuration : filtres bien formés, courbe filtrée seulement par semaine, période « ce mois »", () => {
    const where = [{ by: "by_campaign", op: "contains", values: ["Brand"], exclude: true }];
    expect(validateWidgetConfig("custom_kpi", { metric: "cost", where, period: "month" })).toEqual({ metric: "cost", where, period: "month" });
    expect(validateWidgetConfig("segment_table", { segment: "zone", where: [] })).toEqual({ segment: "zone" });
    expect(validateWidgetConfig("custom_timeseries", { metric: "cost", weeks: 8, where })).toEqual({ metric: "cost", weeks: 8, where });
    expect(() => validateWidgetConfig("custom_timeseries", { metric: "cost", where })).toThrow(/par semaine/);
    expect(() => validateWidgetConfig("custom_kpi", { metric: "cost", where: [{ by: "Zone v3", op: "eq", values: ["x"] }] })).toThrow(/where 1/);
    expect(() => validateWidgetConfig("custom_kpi", { metric: "cost", period: "year" })).toThrow(/period invalide/);
    expect(validateWidgetConfig("custom_kpi", { metric: "cost", period: "d30" })).toEqual({ metric: "cost", period: "d30" });
    expect(ownPeriod("d7", "2026-11-29")).toEqual({ since: "2026-11-23", until: "2026-11-29" });
    expect(ownPeriod("d30", "2026-11-29")).toEqual({ since: "2026-10-31", until: "2026-11-29" });
    expect(ownPeriod("month", "2026-11-29")).toEqual({ since: "2026-11-01", until: "2026-11-29" });
    expect(ownPeriod(undefined, "2026-11-29")).toBeNull();
  });
});

describe("groupes d'annonces et annonces", () => {
  const ads = metaCustomRows([
    { campaign_name: "C1", adset_name: "Broad 40+", ad_name: "Promo [Video A]", spend: "30", clicks: "10", impressions: "100" },
    { campaign_name: "C1", adset_name: "Broad 40+", ad_name: "Promo [Static B]", spend: "20", clicks: "5", impressions: "50" },
    { campaign_name: "C1", adset_name: "Retargeting", ad_name: "Promo [Video A]", spend: "10", clicks: "2", impressions: "20" },
  ], () => 0);
  it("regroupe par ensemble et par annonce quand Meta est lu au niveau annonce", () => {
    expect(aggregateBy(ads, BUILTIN_SEGMENTS.by_ad_group.keyOf, null).get("Broad 40+")).toMatchObject({ cost: 50, clicks: 15 });
    expect(aggregateBy(ads, BUILTIN_SEGMENTS.by_ad.keyOf, null).get("Promo [Video A]")).toMatchObject({ cost: 40 });
    expect(filterRows(ads, [{ by: "by_ad", op: "contains", values: ["static"] }], defs)).toHaveLength(1);
  });
  it("un segment lu dans le nom des annonces fonctionne, et demande ce niveau", () => {
    const d = parseDefinitions({ segments: [{ name: "Creative", rules: [{ platform: "meta", when: [{ field: "ad", any: [{ op: "regex", value: "\\[(.*?)\\]" }] }], value: "", capture: { group: 1 } }] }] });
    expect([...aggregateBySegment(ads, d.segments[0], null).entries()].map(([k, v]) => [k, v.cost])).toEqual([["Video A", 40], ["Static B", 20]]);
    expect(levelNeeded("creative", d)).toEqual({ adGroup: true, ad: true });
    expect(levelNeeded("by_ad_group", d)).toEqual({ adGroup: true, ad: false });
    expect(levelNeeded("by_campaign", d)).toEqual({ adGroup: false, ad: false });
  });
});
