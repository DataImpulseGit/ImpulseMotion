import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/relay-tool", () => ({ relayDirectTool: vi.fn() }));

import { ga4Date, normalizeGa4PropertyId, parseGa4Report } from "@/lib/ga4";
import { ga4Display, isGa4Ratio } from "@/lib/ga4-metrics";
import { validateWidgetConfig } from "@/lib/dashboard-types";

describe("GA4", () => {
  it("normalise un identifiant de propriété", () => {
    expect(normalizeGa4PropertyId("properties/348823772")).toBe("348823772");
    expect(normalizeGa4PropertyId(" 348 823 772 ")).toBe("348823772");
    expect(normalizeGa4PropertyId("G-ABC123")).toBeNull();
    expect(normalizeGa4PropertyId("12")).toBeNull();
    expect(normalizeGa4PropertyId(null)).toBeNull();
  });
  it("lit les lignes d'un rapport et saute une ligne illisible", () => {
    const r = parseGa4Report({
      rows: [
        { dimensionValues: [{ value: "Paid Search" }], metricValues: [{ value: "2961" }, { value: "0.61" }] },
        { dimensionValues: [{ value: "Direct" }], metricValues: [{ value: "abc" }] },
      ],
      rowCount: 11,
    });
    expect(r).toEqual({ rows: [{ dimensions: ["Paid Search"], metrics: [2961, 0.61] }], rowCount: 11 });
    expect(parseGa4Report({})).toEqual({ rows: [], rowCount: 0 });
  });
  it("affiche les taux en pourcentage et garde les compteurs", () => {
    expect(ga4Display("engagementRate", 0.6123)).toBe(61.23);
    expect(ga4Display("sessions", 2961)).toBe(2961);
    expect(isGa4Ratio("engagementRate")).toBe(true);
    expect(isGa4Ratio("avgSessionDuration")).toBe(true);
    expect(isGa4Ratio("revenue")).toBe(false);
  });
  it("remet la date GA4 au format ISO", () => {
    expect(ga4Date("20261123")).toBe("2026-11-23");
    expect(ga4Date("2026-11-23")).toBe("2026-11-23");
  });
  it("valide la configuration des widgets GA4", () => {
    expect(validateWidgetConfig("ga4_kpi", { metric: "sessions", source: "meta" })).toEqual({ metric: "sessions" });
    expect(validateWidgetConfig("ga4_table", { dimension: "channel", limit: 99 })).toEqual({ dimension: "channel", limit: 30 });
    expect(validateWidgetConfig("ga4_table", { dimension: "landingPage" })).toEqual({ dimension: "landingPage", limit: 10 });
    expect(() => validateWidgetConfig("ga4_timeseries", { metric: "spend" })).toThrow(/metric GA4 invalide/);
    expect(() => validateWidgetConfig("ga4_table", { dimension: "x" })).toThrow(/dimension GA4 invalide/);
  });
});
