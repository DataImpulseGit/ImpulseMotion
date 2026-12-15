import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EARLY_MAX_POSTS, EARLY_STABLE_MS, EarlyStart, pilotRecent, worthStarting } from "@/lib/mo/pilot";

function rig() {
  let t = 0; const timers = new Set<{ at: number; fn: () => void }>(); const posts: string[] = [];
  const early = new EarlyStart({ post: (x) => posts.push(x), later: (fn, ms) => { const e = { at: t + ms, fn }; timers.add(e); return () => timers.delete(e); } });
  return { early, posts, pass: (ms: number) => { t += ms; for (const e of [...timers]) if (e.at <= t) { timers.delete(e); e.fn(); } } };
}

describe("Départ anticipé — ce que la page envoie (S4.21)", () => {
  it("seulement un texte qui ne bouge plus, et une seule fois", () => {
    const r = rig(); r.early.hear("mets cinquante euros", true); r.pass(EARLY_STABLE_MS - 50); r.early.hear("mets cinquante euros de budget", true); r.pass(EARLY_STABLE_MS - 1); expect(r.posts).toEqual([]);
    r.pass(1); expect(r.posts).toEqual(["mets cinquante euros de budget"]);
    r.early.hear("mets cinquante euros de budget ", true); r.pass(1000); expect(r.posts.length).toBe(1);
  });
  it("sans onglet partagé, sans texte partiel ou micro relâché : rien", () => {
    const r = rig(); r.early.hear("mets cinquante euros de budget", false); r.pass(1000); r.early.hear("", true); r.pass(1000);
    r.early.hear("ouvre la campagne Noël", true); r.early.hear("", false); r.pass(1000); expect(r.posts).toEqual([]);
  });
  it("une phrase en suspens, trop courte, ou un ordre à la page elle-même : rien", () => {
    for (const t of ["ouvre ça", "mets le budget à", "clique sur le bouton de", "ouvre la campagne d'", "je prends la main", "arrête mon Chrome"]) expect(worthStarting(t), t).toBe(false);
    for (const t of ["mets le budget à 50", "ouvre la campagne Noël", "descends un peu"]) expect(worthStarting(t), t).toBe(true);
  });
  it("peu d'essais par phrase, remis à zéro à la suivante", () => {
    const r = rig(); for (let i = 0; i < 8; i++) { r.early.hear(`ouvre la campagne numéro ${i}`, true); r.pass(EARLY_STABLE_MS); }
    expect(r.posts.length).toBe(EARLY_MAX_POSTS); r.early.hear("", false); r.early.hear("ouvre la campagne Noël", true); r.pass(EARLY_STABLE_MS); expect(r.posts.length).toBe(EARLY_MAX_POSTS + 1);
  });
});

describe("Boucle rapide — ce que l'app envoie", () => {
  it("les derniers échanges en phrases, sans carte ni inventaire", () => {
    const at = "2026-12-15T10:00:00.000Z";
    expect(pilotRecent([{ role: "user", content: "vieux", at }, { role: "user", content: "ouvre Noël", at }, { role: "assistant", content: '{"say":"C\'est ouvert.","cards":[{"type":"note","title":"T","markdown":"secret"}]}', at }, { role: "action", content: "ligne de journal", at }, { role: "user", content: "x".repeat(900), at }] as never).map((m) => m.content.slice(0, 20))).toEqual(["vieux", "ouvre Noël", "C'est ouvert.", "x".repeat(20)]);
  });
  it("la route de chat ajoute la part « pilot » pour l'onglet partagé seulement ; la route anticipée n'écrit rien", () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "../..", f), "utf8");
    expect(read("app/api/mo/[id]/chat/route.ts")).toContain('belt.name === "browser" && body.tab === true ? { pilot:');
    const early = read("app/api/mo/[id]/early/route.ts"); expect(early).toContain("requireStaff()"); expect(early).toContain("loadBoard(id, guard.session.userId)"); expect(early).not.toMatch(/append|startAiJob|postMoCards/);
    expect(read("components/mo/mo-page.tsx")).toContain("useEarlyStart(");
  });
});
