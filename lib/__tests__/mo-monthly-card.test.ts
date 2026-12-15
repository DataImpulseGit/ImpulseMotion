/** The monthly card as it is drawn: the step it is at, its one main button, what Mo proposed, the sharing panel. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonthlyCardBody } from "@/components/mo/monthly-card";
import { applyMonthlyEdit, sanitizeMonthlyDoc, type MonthlyDoc } from "@/lib/mo/monthly";
import type { MoCard } from "@/lib/mo/model";

const base = sanitizeMonthlyDoc({
  clientId: "dash_nat", clientName: "Naturalia", month: "2026-11", period: { since: "2026-11-01", until: "2026-11-30" }, compareLabel: "vs octobre 2026", context: "", nextDate: "", writing: { state: "done", at: "2026-12-01T10:00:00Z", context: "" },
  sections: [
    { id: "global", kind: "overview", title: "Un mois à 20 € par achat", byMo: ["title", "learnings"], lists: { learnings: ["ADV+ porte la dépense."] }, kpis: [{ label: "Dépense", value: "1 000 €", delta: "+25 %", tone: "neutral", year: "+100 % vs nov. 2025", yearTone: "neutral" }] },
    { id: "creas-meta", kind: "creatives", platform: "meta", title: "Créas", lists: {}, creatives: [{ name: "UGC Lisa", adId: "111", metrics: {}, badge: "winner", proposed: true }] },
    { id: "suite", kind: "next", title: "La suite", lists: {} },
  ],
})!;
const deck = { link: "https://docs.google.com/presentation/d/deck_0000000001/edit", at: "", id: "deck_0000000001", version: 2, pending: 0 };
const html = (doc: MonthlyDoc, busy: string | null = null) => renderToStaticMarkup(createElement(MonthlyCardBody, { card: { id: "m", type: "monthly", title: "", doc } as unknown as Extract<MoCard, { type: "monthly" }>, busy, onOp: () => undefined }));
const main = (h: string) => /<button[^>]*data-monthly-main[^>]*>(.*?)<\/button>/.exec(h)![1].replace(/<[^>]+>/g, "").trim();
const give = (h: string) => /<button[^>]*data-monthly-give[^>]*>/.exec(h)![0];

describe("Carte monthly", () => {
  it("un seul bouton principal, selon l'étape", () => {
    expect(main(html(base))).toBe("Créer le Google Slides");
    expect(html(base)).toContain("Ce clic te donne aussi l&#x27;accès en modification");
    expect(main(html(applyMonthlyEdit(base, { writing: { state: "running", at: "x" } })))).toBe("J&#x27;écris les textes…");
    expect(main(html(applyMonthlyEdit(base, { writing: { state: "failed", at: "x", error: "Raté." } })))).toBe("Rédiger");
    expect(main(html(applyMonthlyEdit(base, { title: { section: "global", value: "[À COMPLÉTER]" } })))).toBe("Voir ce qui manque (1)");
    expect(main(html({ ...base, deck }))).toBe("Partager");
    expect(html({ ...base, deck })).toContain("Le deck est prêt (version 2).");
  });
  it("montre ce que Mo propose, et propose de réécrire quand le contexte change", () => {
    const h = html(base);
    expect(h.match(/Proposé par Mo/g)).toHaveLength(1); expect(h).toContain("border-dashed text-ui-fg"); expect(h).toContain("+100 % vs nov. 2025");
    expect(h).toContain("Qu&#x27;est-ce qui a changé en novembre ?"); expect(h).not.toContain("Réécrire avec ce contexte");
    expect(html(applyMonthlyEdit(base, { context: "Soldes" }))).toContain("Réécrire avec ce contexte");
    expect(html(applyMonthlyEdit(base, { list: { section: "global", key: "learnings", items: ["À moi"] } }))).not.toContain("Proposé par Mo</span></span>");
  });
  it("une plateforme muette : sa section, sa cause, « Réessayer »", () => {
    const h = html(sanitizeMonthlyDoc({ ...base, sections: [...base.sections, { id: "tiktok", kind: "channel", platform: "tiktok", error: "TikTok Ads n'a pas répondu", lists: {} }] })!);
    expect(h).toContain("TikTok Ads n&#x27;a pas répondu."); expect(h).toContain("Réessayer");
  });
  it("l'an dernier non lu : dit sur la section, avec « Réessayer », sans empêcher de créer le Slides", () => {
    const h = html(sanitizeMonthlyDoc({ ...base, sections: base.sections.map((s) => (s.id === "global" ? { ...s, note: "Novembre 2025 n'a pas pu être lu pour Google Ads" } : s)) })!);
    expect(h).toContain("Novembre 2025 n&#x27;a pas pu être lu pour Google Ads."); expect(h).toContain("Réessayer");
    expect(main(h)).toBe("Créer le Google Slides");
  });
  it("une plateforme revenue après la rédaction : propose d'écrire les textes qui manquent", () => {
    const back = { id: "tiktok", kind: "channel", platform: "tiktok", lists: {}, kpis: [{ label: "Dépense", value: "300 €" }] };
    expect(html(sanitizeMonthlyDoc({ ...base, sections: [...base.sections, back] })!)).toContain("Écrire les textes manquants");
    expect(html(sanitizeMonthlyDoc({ ...base, sections: [...base.sections, { ...back, title: "TikTok démarre" }] })!)).not.toContain("Écrire les textes manquants");
    expect(html(base)).not.toContain("Écrire les textes manquants");
  });
  it("partage : l'extérieur à part, avec son domaine ; pas d'accès avant « J'ai relu le deck » ; l'agence directement", () => {
    const panel = (emails: string[]) => html({ ...base, deck, share: { emails, role: "reader" } });
    const out = panel(["claire@naturalia.fr", "paul@impulse-analytics.com"]);
    expect(out).toContain("1 adresse hors de l&#x27;agence : naturalia.fr"); expect(out).toContain("J&#x27;ai relu le deck"); expect(give(out)).toContain("disabled");
    expect(out).toContain("Donner l&#x27;accès à 2 personnes");
    expect(give(panel(["paul@impulse-analytics.com"]))).not.toContain("disabled=");
    expect(html({ ...base, deck })).not.toContain("data-monthly-share");
  });
});
