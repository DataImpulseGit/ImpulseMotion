import { describe, expect, it } from "vitest";
import { fromFunnelFields, metaWindowsFromFunnelLabel, parseDefinitions, ratioValue, segmentFields, segmentValue, termsFor, testText } from "@/lib/dashboard-definitions";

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

describe("parseDefinitions : mesures de base", () => {
  it("écarte une métrique qui porte le nom d'une mesure de base (elle serait comptée deux fois)", () => {
    const d = parseDefinitions({
      metrics: [
        { id: "clicks", name: "Clicks", terms: [{ platform: "meta", kind: "meta_action", key: "link_click" }] },
        { id: "leads", name: "Leads", terms: [{ platform: "meta", kind: "meta_action", key: "lead" }] },
      ],
      ratios: [{ id: "cr", name: "CR", numerator: "leads", denominator: "clicks", unit: "percent" }],
    });
    expect(d.metrics.map((m) => m.id)).toEqual(["leads"]);
    expect(d.ratios.map((r) => r.denominator)).toEqual(["clicks"]);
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

describe("expressions régulières et valeur lue dans le nom", () => {
  const defs = parseDefinitions({ segments: [{ name: "Creative", fallback: "Sans crochet", rules: [
    { platform: "meta", when: [{ field: "ad", any: [{ op: "regex", value: "\\[(.*?)\\]" }] }], value: "", capture: { group: 1 } },
    { platform: "google", when: [{ field: "adGroup", any: [{ op: "regex", value: "\\[(.+?)\\]" }] }], value: "", capture: { group: 0, remove: ["[", "]"] } },
    { when: [{ field: "campaign", any: [{ op: "regex", value: "^(FR|BE) " }] }], value: "Francophone" },
    { when: [{ field: "campaign", any: [{ op: "regex", value: "(" }] }], value: "Jamais" },
  ] }] });
  const seg = defs.segments[0];

  it("garde la capture, écarte une expression qui ne compile pas", () => {
    expect(seg.rules).toHaveLength(3);
    expect(seg.rules[0].capture).toEqual({ group: 1 });
    expect(seg.rules[1].capture).toEqual({ group: 0, remove: ["[", "]"] });
  });

  it("lit la valeur entre crochets, par plateforme", () => {
    expect(segmentValue(seg, "meta", { campaign: "X", ad: "Promo [Video A] v2" })).toBe("Video A");
    expect(segmentValue(seg, "google", { campaign: "X", adGroup: "Search [Lookalike 1%]" })).toBe("Lookalike 1%");
    expect(segmentValue(seg, "meta", { campaign: "FR Brand", ad: "sans crochet" })).toBe("Francophone");
    expect(segmentValue(seg, "meta", { campaign: "US Brand", ad: "sans crochet" })).toBe("Sans crochet");
    // Crochets vides : la capture ne donne rien, la règle suivante s'applique.
    expect(segmentValue(seg, "meta", { campaign: "BE Promo", ad: "[]" })).toBe("Francophone");
  });

  it("une capture sans test regex n'a pas de sens : la règle est écartée", () => {
    const d = parseDefinitions({ segments: [{ name: "S", rules: [{ when: [{ field: "ad", any: [{ op: "contains", value: "x" }] }], value: "", capture: { group: 1 } }] }] });
    expect(d.segments[0].rules).toHaveLength(0);
  });

  it("Funnel : =match et =matchresult deviennent une règle à capture", () => {
    const r = fromFunnelFields([{
      field_id: "cf1_Creative", field_name: "Creative 2", is_dimension: true, has_rules: true,
      rules: { "=case": [{ "=when": { sourceType: { "=eq": "facebookads" } }, "=then": { "=case": [
        { "=when": { "facebookads-ad_name": { "=match": "\\[(.*?)\\]" } }, "=then": { "=value": [{ "=matchresult": "1" }] } },
      ] } }] },
    }]);
    expect(r.skipped).toEqual([]);
    expect(r.definitions.segments[0].rules).toEqual([{ platform: "meta", when: [{ field: "ad", any: [{ op: "regex", value: "\\[(.*?)\\]" }] }], value: "", capture: { group: 1 } }]);
  });
});

describe("Funnel : conversions Google désignées par leur nom ou leur catégorie", () => {
  it("allConv sous condition de nom → une action par nom, en « toutes les conversions »", () => {
    const r = fromFunnelFields([{
      field_id: "cf1_ATC", field_name: "Total Adds to Cart", is_dimension: false, has_rules: true,
      rules: { "=case": [
        { "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
          { "=when": { "adwords-conversionName": { "=or": [{ "=icontains": "add to cart" }, { "=icontains": "adds to cart" }] } }, "=then": { "=value": [{ "=get": "adwords-allConv" }] } },
        ] } },
        { "=when": { sourceType: { "=eq": "facebookads" } }, "=then": { "=case": [{ "=when": true, "=then": { "=value": [{ "=get": "facebookads-actions.offsite_conversion.fb_pixel_add_to_cart" }] } }] } },
      ] },
    }, {
      field_id: "cf1_PV", field_name: "Purchase Value", is_dimension: false, unit: "monetary", has_rules: true,
      rules: { "=case": [{ "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
        { "=when": { "adwords-conversionCategoryName": { "=icontains": "purchase" } }, "=then": { "=value": [{ "=get": "adwords-allConvValue" }] } },
        { "=when": { "adwords-conversionName": { "=eq": "Achat boutique" } }, "=then": { "=value": [{ "=get": "adwords-conversions" }] } },
      ] } }] },
    }]);
    expect(r.skipped).toEqual([]);
    const [atc, pv] = r.definitions.metrics;
    expect(atc.terms).toEqual([
      { platform: "google", kind: "google_conversion", key: "add to cart", by: "name", all: true },
      { platform: "google", kind: "google_conversion", key: "adds to cart", by: "name", all: true },
      { platform: "meta", kind: "meta_action", key: "offsite_conversion.fb_pixel_add_to_cart" },
    ]);
    expect(pv.terms).toEqual([
      { platform: "google", kind: "google_conversion_value", key: "purchase", by: "category", all: true },
      { platform: "google", kind: "google_conversion", key: "Achat boutique", by: "name", exact: true },
    ]);
  });

  it("by / exact / all ne valent que pour Google", () => {
    const d = parseDefinitions({ metrics: [{ name: "M", terms: [{ platform: "meta", kind: "meta_action", key: "lead", by: "name", all: true, exact: true }] }] });
    expect(d.metrics[0].terms).toEqual([{ platform: "meta", kind: "meta_action", key: "lead" }]);
  });
});

describe("Funnel : règles par compte (sourceName) et par date", () => {
  const leads = {
    field_id: "cf1_Leads", field_name: "Total Leads", is_dimension: false, has_rules: true,
    rules: { "=case": [{ "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
      { "=when": { "=and": [{ "adwords-conversionCategoryName": { "=eq": "SUBMIT_LEAD_FORM" } }, { date: { "=lt": "2025-10-01" } }] }, "=then": { "=value": [{ "=get": "adwords-allConv" }] } },
      { "=when": { date: { "=gte": "2025-10-01" } }, "=then": { "=value": [{ "=get": "adwords-conversions.7324675672" }] } },
      { "=when": { sourceName: { "=icontains": "autre client" } }, "=then": { "=value": [{ "=get": "adwords-conversions.111" }] } },
      { "=when": { sourceName: { "=icontains": "icn" } }, "=then": { "=value": [{ "=get": "adwords-conversions.222" }] } },
    ] } }] },
  };
  const zone = {
    field_id: "dim-1_Zone", field_name: "Zone", is_dimension: true, has_rules: true,
    rules: { "=case": [
      { "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [{ "=when": { sourceName: { "=icontains": "Japan" } }, "=then": { "=value": [{ "=string": "Japan" }] } }] } },
      { "=when": true, "=then": { "=case": [{ "=when": { campaign: { "=contains": "NA" } }, "=then": { "=value": [{ "=string": "NA" }] } }] } },
    ] },
  };

  it("sans contexte : comme avant, la règle par compte est signalée et laissée", () => {
    const r = fromFunnelFields([leads, zone], { today: "2026-12-01" });
    expect(r.partial.map((p) => p.reason).join(" ")).toContain("sourceName");
    expect(r.definitions.metrics[0].terms.map((t) => t.key)).toEqual(["7324675672"]);
  });

  it("avec les comptes du dashboard : garde les règles de ses comptes, écarte celles des autres et celles d'avant", () => {
    const r = fromFunnelFields([leads, zone], { today: "2026-12-01", sourceNames: { google: ["ICN - ARTEM"], meta: ["ICN Business School"] } });
    expect(r.partial).toEqual([]);
    expect(r.definitions.metrics[0].terms.map((t) => t.key)).toEqual(["7324675672", "222"]);
    expect(r.definitions.segments[0].rules).toEqual([{ when: [{ field: "campaign", any: [{ op: "contains", value: "NA" }] }], value: "NA" }]);
    const japan = fromFunnelFields([zone], { sourceNames: { google: ["Liferay Japan - KW"] } });
    expect(japan.definitions.segments[0].rules[0]).toEqual({ platform: "google", when: [], value: "Japan" });
  });

  it("une date encore à venir n'est pas tranchée", () => {
    const r = fromFunnelFields([leads], { today: "2025-06-01" });
    expect([...r.partial, ...r.skipped].map((p) => p.reason).join(" ")).toContain("date");
  });
});

describe("attribution Meta du dashboard", () => {
  it("ne garde que des fenêtres connues, dans l'ordre de Meta", () => {
    expect(parseDefinitions({ metaWindows: ["1d_view", "7d_click", "42d_click", 3] }).metaWindows).toEqual(["7d_click", "1d_view"]);
    expect(parseDefinitions({ metaWindows: [] }).metaWindows).toBeUndefined();
    expect(parseDefinitions({}).metaWindows).toBeUndefined();
    expect(parseDefinitions({ metaClicks: "link" }).metaClicks).toBe("link");
    expect(parseDefinitions({ metaClicks: "all" }).metaClicks).toBeUndefined();
  });
  it("se lit dans le libellé de la source Funnel", () => {
    expect(metaWindowsFromFunnelLabel("Ad | 7-day click, 1-day view | Actions, Conversions, Ad Creative, Video")).toEqual(["7d_click", "1d_view"]);
    expect(metaWindowsFromFunnelLabel("Ad | 7-day click | Actions, Conversions, Video")).toEqual(["7d_click"]);
    expect(metaWindowsFromFunnelLabel("Ad | Actions, Conversions, Ad Creative, Video")).toBeNull();
  });
});

describe("comptes supplémentaires", () => {
  it("garde des identifiants de compte propres, sans doublon, et rien quand il n'y en a pas", () => {
    expect(parseDefinitions({ extraAccounts: { meta: ["act_1248520098607619", "1248520098607619", "abc", 42], google: ["636-458-6756"] } }).extraAccounts)
      .toEqual({ meta: ["1248520098607619"], google: ["6364586756"] });
    expect(parseDefinitions({ extraAccounts: { meta: [] } }).extraAccounts).toBeUndefined();
    expect(parseDefinitions({ extraAccounts: "x" }).extraAccounts).toBeUndefined();
  });
});

describe("règles par compte publicitaire", () => {
  const country = {
    field_id: "dim-1_Country", field_name: "Country", is_dimension: true, has_rules: true,
    rules: { "=case": [{ "=when": { sourceType: { "=eq": "facebookads" } }, "=then": { "=case": [
      { "=when": { sourceName: { "=icontains": "France" } }, "=then": { "=value": [{ "=string": "FR" }] } },
      { "=when": { sourceName: { "=icontains": "Deutschland" } }, "=then": { "=value": [{ "=string": "DE" }] } },
      { "=when": { sourceName: { "=icontains": "Italia" } }, "=then": { "=value": [{ "=string": "IT" }] } },
    ] } }] },
  };
  const accounts = { meta: [{ id: "108994799191266", names: ["Cotton Bird France", "Cotton Bird France - 7J"] }, { id: "1765998080376994", names: ["Cotton Bird Deutschland"] }] };
  it("une règle écrite pour une source devient une règle pour les lignes de ce compte", () => {
    const seg = fromFunnelFields([country], { accounts }).definitions.segments[0];
    expect(seg.rules).toEqual([
      { platform: "meta", when: [], value: "FR", accounts: ["108994799191266"] },
      { platform: "meta", when: [], value: "DE", accounts: ["1765998080376994"] },
    ]);
    expect(segmentValue(seg, "meta", { campaign: "X" }, "1765998080376994")).toBe("DE");
    expect(segmentValue(seg, "meta", { campaign: "X" }, "108994799191266")).toBe("FR");
    expect(segmentValue(seg, "meta", { campaign: "X" })).toBe("Autre");
  });
  it("une règle qui vaut pour tous les comptes de la plateforme reste sans restriction", () => {
    const one = fromFunnelFields([country], { accounts: { meta: [accounts.meta[0]] } }).definitions.segments[0];
    expect(one.rules).toEqual([{ platform: "meta", when: [], value: "FR" }]);
  });
  it("garde les identifiants de compte propres", () => {
    const d = parseDefinitions({ segments: [{ name: "Pays", rules: [{ when: [], value: "FR", accounts: ["act_108994799191266", "x"] }, { when: [], value: "??" }] }] });
    expect(d.segments[0].rules).toEqual([{ when: [], value: "FR", accounts: ["108994799191266"] }]);
  });
});

describe("Funnel : règles par clé de source (espace partagé entre clients)", () => {
  const client = {
    field_id: "cf1_Client", field_name: "IA - Client", is_dimension: true, has_rules: true,
    rules: { "=case": [{ "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
      { "=when": { sourceKey: { "=eq": "adwords:aaa" } }, "=then": { "=value": [{ "=string": "Along" }] } },
      { "=when": { sourceKey: { "=or": [{ "=eq": "adwords:bbb" }, { "=eq": "adwords:ccc" }] } }, "=then": { "=value": [{ "=string": "Decathlon Travel" }] } },
    ] } }] },
  };
  const leads = {
    field_id: "cf1_L", field_name: "Leads", is_dimension: false, has_rules: true,
    rules: { "=case": [{ "=when": { sourceType: { "=eq": "adwords" } }, "=then": { "=case": [
      { "=when": { sourceKey: { "=eq": "adwords:aaa" } }, "=then": { "=value": [{ "=get": "adwords-conversions.1" }] } },
      { "=when": { sourceKey: { "=eq": "adwords:bbb" } }, "=then": { "=value": [{ "=get": "adwords-conversions.2" }] } },
    ] } }] },
  };
  it("ne garde que les règles des sources du dashboard", () => {
    const r = fromFunnelFields([client, leads], { sourceNames: {}, accounts: { google: [{ id: "2399262480", names: ["Decathlon Travel - Standard"], sourceKeys: ["adwords:bbb", "adwords:zzz"] }] } });
    expect(r.definitions.segments[0].rules).toEqual([{ platform: "google", when: [], value: "Decathlon Travel" }]);
    expect(r.definitions.metrics[0].terms.map((t) => t.key)).toEqual(["2"]);
  });
  it("sans les comptes du dashboard : signalé, pas deviné", () => {
    const r = fromFunnelFields([leads]);
    expect(r.skipped.map((x) => x.reason).join(" ")).toContain("sourceKey");
  });
});
