import { describe, expect, it } from "vitest";
import { fromFunnelFields, parseDefinitions, ratioValue, segmentFields, segmentValue, termsFor, testText } from "@/lib/dashboard-definitions";

const zone = {
  id: "zone", name: "Zone", fallback: "Undefined",
  rules: [
    { platform: "google", when: [{ field: "adGroup", any: [{ op: "contains", value: "BRZ" }] }], value: "LATAM" },
    { when: [{ field: "campaign", any: [{ op: "contains", value: "NA " }, { op: "contains", value: "NA |" }] }], value: "NA" },
    { when: [{ field: "campaign", any: [{ op: "icontains", value: "brand" }] }, { field: "campaign", any: [{ op: "noticontains", value: "non brand" }] }], value: "Brand" },
  ],
};

describe("parseDefinitions", () => {
  it("garde ce qui est valide et jette le reste", () => {
    const d = parseDefinitions({
      segments: [zone, { name: "", rules: [] }, { name: "Vide", rules: [{ when: [], value: "x" }] }],
      metrics: [
        { name: "Leads", terms: [{ platform: "google", kind: "google_conversion", key: "123" }, { platform: "meta", kind: "google_conversion", key: "x" }] },
        { name: "Rien", terms: [] },
      ],
      ratios: [{ name: "CP Lead", unit: "money", numerator: "cost", denominator: "leads" }, { name: "Faux", numerator: "cost", denominator: "inconnu" }],
    });
    expect(d.segments.map((s) => s.name)).toEqual(["Zone", "Vide"]);
    expect(d.segments[1].rules).toEqual([]); // a rule with neither condition nor platform is dropped
    expect(d.metrics).toHaveLength(1);
    expect(d.metrics[0].terms).toHaveLength(1); // a Google kind on Meta is refused
    expect(d.ratios.map((r) => r.id)).toEqual(["cp_lead"]);
  });
  it("accepte une chaîne JSON, rend vide sur n'importe quoi", () => {
    expect(parseDefinitions(JSON.stringify({ segments: [zone] })).segments).toHaveLength(1);
    expect(parseDefinitions("pas du json")).toEqual({ segments: [], metrics: [], ratios: [] });
    expect(parseDefinitions(null)).toEqual({ segments: [], metrics: [], ratios: [] });
  });
  it("donne des identifiants uniques", () => {
    const d = parseDefinitions({ segments: [{ ...zone, id: "" }], metrics: [{ name: "Zone", terms: [{ platform: "meta", kind: "meta_action", key: "lead" }] }] });
    expect([d.segments[0].id, d.metrics[0].id]).toEqual(["zone", "zone_2"]);
  });
});

describe("segmentValue", () => {
  const def = parseDefinitions({ segments: [zone] }).segments[0];
  it("prend la première règle qui passe, par plateforme", () => {
    expect(segmentValue(def, "google", { campaign: "NA | Search", adGroup: "BRZ - generic" })).toBe("LATAM");
    expect(segmentValue(def, "meta", { campaign: "NA | Prospecting", adGroup: "BRZ" })).toBe("NA");
  });
  it("exige toutes les conditions d'une règle", () => {
    expect(segmentValue(def, "meta", { campaign: "FR Brand" })).toBe("Brand");
    expect(segmentValue(def, "meta", { campaign: "FR Non Brand" })).toBe("Undefined");
  });
  it("respecte la casse quand la règle la demande", () => {
    expect(segmentValue(def, "meta", { campaign: "na | test" })).toBe("Undefined");
    expect(testText({ op: "istartswith", value: "ia" }, "IA - SEA")).toBe(true);
    expect(testText({ op: "eq", value: "a" }, null)).toBe(false);
  });
  it("dit quels noms lire", () => {
    expect(segmentFields(def, "google")).toEqual(["campaign", "adGroup"]);
    expect(segmentFields(def, "meta")).toEqual(["campaign"]);
  });
});

describe("ratioValue", () => {
  it("divise, en pourcentage si demandé, 0 sans dénominateur", () => {
    expect(ratioValue({ id: "a", name: "a", unit: "money", numerator: "cost", denominator: "leads" }, { cost: 100, leads: 4 })).toBe(25);
    expect(ratioValue({ id: "a", name: "a", unit: "percent", numerator: "leads", denominator: "clicks" }, { leads: 2, clicks: 50 })).toBe(4);
    expect(ratioValue({ id: "a", name: "a", unit: "money", numerator: "cost", denominator: "leads" }, { cost: 100 })).toBe(0);
  });
});

describe("fromFunnelFields", () => {
  const leads = {
    field_id: "cf1_Leads", field_name: "Leads", unit: "number", has_rules: true,
    dependencies: [{ id: "adwords-conversions.18248083", name: "Request for Demo" }],
    rules: { "=case": [
      { "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [{ "=when": true, "=then": { "=value": [{ "=get": "adwords-conversions.371251601" }, { "=add": { "=get": "adwords-conversions.18248083" } }] } }] } },
      { "=when": { sourceType: { "=eq": "linkedin_api" } }, "=then": { "=case": [{ "=when": true, "=then": { "=value": [{ "=get": "linkedin_api-adAnalytics_oneClickLeads" }] } }] } },
      { "=when": { sourceType: { "=eq": "facebookads" } }, "=then": { "=case": [{ "=when": true, "=then": { "=value": [{ "=get": "facebookads-actions.onsite_conversion.lead_grouped" }] } }] } },
    ] },
  };
  const zoneField = {
    field_id: "cf1_Zone", field_name: "Zone", is_dimension: true, has_rules: true,
    rules: { "=case": [
      { "=when": { sourceType: { "=eq": "funnel_plan" } }, "=then": { "=value": [{ "=get": "funnel_plan-breakdown1_field_value" }] } },
      { "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
        { "=when": { sourceName: { "=icontains": "Japan" } }, "=then": { "=value": [{ "=string": "Japan" }] } },
        { "=when": { "adwords-ad_group_name": { "=contains": "BRZ" } }, "=then": { "=value": [{ "=string": "LATAM" }] } },
      ] } },
      { "=when": true, "=then": { "=case": [
        { "=when": { campaign: { "=or": [{ "=contains": "NA " }, { "=contains": "NA |" }] } }, "=then": { "=value": [{ "=string": "NA" }] } },
        { "=when": { "=and": [{ campaign: { "=icontains": "brand" } }, { campaign: { "=noticontains": "non brand" } }] }, "=then": { "=value": [{ "=string": "Brand" }] } },
        { "=when": true, "=then": { "=value": [{ "=string": "Undefined" }] } },
      ] } },
    ] },
  };
  const cpLead = { field_id: "cf1_CP_Lead", field_name: "CP Lead", unit: "monetary", formula: "'common-cost' / 'cf1_Leads'" };
  const remaining = { field_id: "cf1_Rem", field_name: "Remaining budget", unit: "monetary", formula: "'funnel_plan-budget'-'common-cost'" };
  const r = fromFunnelFields([leads, zoneField, cpLead, remaining]);

  it("reprend une métrique par événements, sans la plateforme non reliée", () => {
    const m = r.definitions.metrics[0];
    expect(termsFor(m, "google").map((t) => t.key)).toEqual(["371251601", "18248083"]);
    expect(termsFor(m, "google")[1].label).toBe("Request for Demo");
    expect(termsFor(m, "meta").map((t) => t.key)).toEqual(["onsite_conversion.lead_grouped"]);
    expect(r.partial.find((p) => p.name === "Leads")?.reason).toContain("LinkedIn");
  });
  it("reprend un segment, règles dans l'ordre, valeur par défaut", () => {
    const s = r.definitions.segments[0];
    expect(s.fallback).toBe("Undefined");
    expect(segmentValue(s, "google", { campaign: "NA | Search", adGroup: "BRZ" })).toBe("LATAM");
    expect(segmentValue(s, "meta", { campaign: "FR Brand" })).toBe("Brand");
    expect(segmentValue(s, "meta", { campaign: "autre" })).toBe("Undefined");
    expect(r.partial.find((p) => p.name === "Zone")?.reason).toMatch(/sourceName|Funnel Plan/);
  });
  it("reprend une division simple et laisse le reste en le disant", () => {
    expect(r.definitions.ratios).toEqual([{ id: "cp_lead", name: "CP Lead", unit: "money", numerator: "cost", denominator: "leads" }]);
    expect(r.skipped).toEqual([{ name: "Remaining budget", reason: "formule autre qu'une division simple" }]);
  });
});
