import { describe, expect, it } from "vitest";
import { parseDefinitions } from "@/lib/dashboard-definitions";
import {
  aggregateBySegment, conversionActionId, customFields, customTotals, customValue, googleCustomRows, metaCustomRows, metricPlatforms, metricValue,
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
});
