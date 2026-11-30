import { describe, it, expect } from "vitest";
import { DASHBOARD_TEMPLATES, parseDashboardKind, parseTemplateId, templateWidgets } from "@/lib/dashboard-templates";
import { validatePageWidgets } from "@/lib/dashboard-pages";

const COMBOS = [
  { meta: true, google: true, tiktok: true },
  { meta: true, google: false, tiktok: false },
  { meta: false, google: true, tiktok: false },
  { meta: false, google: false, tiktok: true },
  { meta: true, google: true, tiktok: false },
];
const units = { third: 2, half: 3, full: 6 } as const;

describe("modèles de dashboard", () => {
  it("« overview » reste le jeu par défaut historique (null = defaultWidgets)", () => {
    expect(templateWidgets("overview", COMBOS[0])).toBeNull();
    expect(parseTemplateId("inconnu")).toBe("overview");
    expect(parseTemplateId("leadgen")).toBe("leadgen");
    expect(parseDashboardKind("consultant")).toBe("consultant");
    expect(parseDashboardKind("autre")).toBe("client");
  });

  for (const t of DASHBOARD_TEMPLATES.filter((x) => x.id !== "overview")) {
    for (const p of COMBOS) {
      const label = `${t.id} sur ${Object.entries(p).filter(([, v]) => v).map(([k]) => k).join("+")}`;
      it(`${label} : widgets valides, sources liées seulement, rangées complètes`, () => {
        const widgets = templateWidgets(t.id, p, "Marque")!;
        expect(widgets.length).toBeGreaterThan(0);
        // Same rules as the editor and the copilot.
        expect(() => validatePageWidgets(widgets)).not.toThrow();
        for (const w of widgets) {
          const source = w.config.source as string | undefined;
          if (source && source !== "combined") expect(p[source as keyof typeof p], `${w.type} ${w.title}`).toBe(true);
          if (["top_creatives", "demographics", "meta_actions", "ab_tests"].includes(w.type)) expect(p.meta).toBe(true);
          if (w.type === "table" && w.config.kind !== "campaigns") expect(p.google).toBe(true);
        }
        // No hole in the grid: every row adds up to 6 columns.
        let row = 0;
        for (const w of widgets) {
          row += units[w.width];
          expect(row, `rangée dépassée à « ${w.title} »`).toBeLessThanOrEqual(6);
          if (row === 6) row = 0;
        }
        expect(row).toBe(0);
      });
    }
  }
});
