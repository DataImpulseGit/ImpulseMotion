import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** One board in memory: the real storage code (lib/mo/thread.ts) runs on it, with its real limits. */
const row = vi.hoisted(() => ({ id: "b1", title: "Aujourd'hui", messagesJson: "[]", cardsJson: "[]" }));
vi.mock("@/lib/prisma", () => ({ prisma: { moBoard: { findUnique: async () => ({ ...row }), update: async ({ data }: { data: Partial<typeof row> }) => Object.assign(row, data) } } }));

import { MO_MAX_MESSAGES, parseMoEntries, type MoCardSpec } from "@/lib/mo/model";
import { appendMoAction, appendMoAnswer, appendMoUserMessage, postMoCards } from "@/lib/mo/thread";
import { judgeTurnEnd } from "@/lib/mo/turn-end";

let clock = 0;
const at = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();
const read = () => parseMoEntries(row.messagesJson);
const answer = (say: string, more: Record<string, unknown> = {}) => appendMoAnswer("b1", "```mo\n" + JSON.stringify({ say, cards: [], ...more }) + "\n```", at());
const ask = (text: string) => appendMoUserMessage("b1", text, at());
async function turns(n: number, from = 1) { for (let i = from; i < from + n; i++) { await ask(`question ${i}`); await answer(`réponse ${i}`); } }

beforeEach(() => { clock = 0; row.messagesJson = "[]"; row.cardsJson = "[]"; });

describe("Fin d'un tour de Mo", () => {
  it("cent tours de suite, tableau plein compris : chaque réponse est reconnue dès la première lecture", async () => {
    for (let i = 1; i <= 100; i++) {
      await ask(`question ${i}`);
      // Job done, answer not written yet: read again, and the answer before is not taken for this one.
      expect(judgeTurnEnd(read(), "done"), `avant ${i}`).toEqual({ answer: null, readAgain: true, failure: "Mo n'a pas répondu." });
      await answer(`réponse ${i}`, i === 100 ? { open: "/analyse" } : {});
      const end = judgeTurnEnd(read(), "done");
      expect(end, `tour ${i}`).toMatchObject({ readAgain: false, failure: null });
      expect(end.answer?.say).toBe(`réponse ${i}`);
      if (i === 100) expect(end.answer?.open).toBe("/analyse");
    }
    expect(read()).toHaveLength(MO_MAX_MESSAGES);
  });
  it("tableau plein, tour arrêté ou en échec sans réponse : l'ancienne n'est jamais relue, rien n'est attendu", async () => {
    await turns(60); await ask("encore");
    expect(judgeTurnEnd(read(), "stopped")).toEqual({ answer: null, readAgain: false, failure: null });
    expect(judgeTurnEnd(read(), "failed")).toEqual({ answer: null, readAgain: false, failure: "La réponse a échoué." });
  });
  it("une réponse écrite avant l'arrêt est gardée ; un échec reste annoncé", async () => {
    await turns(60); await ask("encore"); await answer("début de réponse");
    expect(judgeTurnEnd(read(), "stopped")).toMatchObject({ answer: { say: "début de réponse" }, failure: null });
    expect(judgeTurnEnd(read(), "failed").failure).toBe("La réponse a échoué.");
  });
  it("une ligne de journal (verdict, fichier) autour de la réponse ne compte pas", async () => {
    await turns(60); await ask("encore");
    await appendMoAction("b1", { kind: "verdict", cardIds: [], label: "Créa gardée" });
    expect(judgeTurnEnd(read(), "done").answer).toBeNull();
    await answer("la voilà");
    await appendMoAction("b1", { kind: "verdict", cardIds: [], label: "Créa coupée" });
    expect(judgeTurnEnd(read(), "done").answer?.say).toBe("la voilà");
  });
  it("tableau illisible ou vide : relu, puis dit", () => {
    expect(judgeTurnEnd(null, "done")).toEqual({ answer: null, readAgain: true, failure: "Mo n'a pas répondu." });
    expect(judgeTurnEnd([], "done").answer).toBeNull();
  });
  it("tableau plein : une réponse ne désigne que les cartes de son tour, pas celles d'il y a quarante tours", async () => {
    const note = (title: string) => ({ type: "note", title, text: title }) as unknown as MoCardSpec;
    for (let i = 1; i <= 100; i++) {
      await ask(`question ${i}`);
      const posted = await postMoCards("b1", [note(`carte ${i}`)], at());
      const stored = await answer(`réponse ${i}`);
      expect(stored?.cardIds, `tour ${i}`).toEqual(posted);
    }
  });
  it("le tableau et l'orbe des autres pages jugent la fin du tour ici, sans compter les réponses", () => {
    for (const f of ["mo-page.tsx", "mo-dock.tsx"]) {
      const src = readFileSync(path.join(process.cwd(), "components/mo", f), "utf8");
      expect(src, f).toContain("judgeTurnEnd(");
      expect(src, f).not.toMatch(/seenTurns/);
    }
  });
});
