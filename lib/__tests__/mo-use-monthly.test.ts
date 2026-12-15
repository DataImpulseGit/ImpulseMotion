/** The hook behind the monthly card, without a browser: a text left while the server is being read stays on screen. */
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("react", () => ({ useRef: (v: unknown) => ({ current: v }), useCallback: (f: unknown) => f }));
import { useMonthly } from "@/components/mo/use-monthly";
import { applyMonthlyEdit, sanitizeMonthlyDoc, type MonthlyDoc, type MonthlyEdit } from "@/lib/mo/monthly";
import type { MoBoardData } from "@/lib/mo/model";

const doc = sanitizeMonthlyDoc({ clientId: "c", clientName: "C", month: "2026-11", sections: [{ id: "meta", kind: "channel", platform: "meta", lists: {} }] })!;
const boardOf = (d: MonthlyDoc) => ({ id: "b1", cards: [{ id: "m", type: "monthly", doc: d }] }) as unknown as MoBoardData;
let server: MonthlyDoc; let screen: MoBoardData; let reads: Array<() => void>;
const shown = () => (screen.cards[0] as unknown as { doc: MonthlyDoc }).doc.context;
const tick = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  server = doc; screen = boardOf(doc); reads = [];
  vi.stubGlobal("fetch", async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") { const b = JSON.parse(init.body!) as { edit?: MonthlyEdit }; if (b.edit) server = applyMonthlyEdit(server, b.edit); return new Response("{}"); }
    const seen = boardOf(server);
    await new Promise<void>((r) => reads.push(r));
    return new Response(JSON.stringify({ board: seen }));
  });
});
const useCard = (act: () => Promise<unknown> = async () => undefined) => useMonthly({ boardRef: { current: screen }, setBoard: (f) => { screen = (f as (b: MoBoardData) => MoBoardData)(screen); }, setError: () => undefined, act });

it("un champ quitté pendant une relecture ne revient pas à l'ancien texte", async () => {
  const op = useCard();
  op("m", { edit: { context: "Ancien" } }); op("m", { reread: true }); await tick();
  op("m", { edit: { context: "Nouveau" } }); await tick();
  reads.shift()!(); await tick();
  expect(shown()).toBe("Nouveau");
  // Read again, with the new text in it.
  reads.shift()!(); await tick();
  expect(shown()).toBe("Nouveau"); expect(server.context).toBe("Nouveau"); expect(reads).toHaveLength(0);
});

it("un champ quitté pendant « Réessayer » : la carte rendue par l'action ne l'efface pas", async () => {
  let end = () => {};
  const op = useCard(() => new Promise<void>((r) => { end = () => { screen = boardOf(doc); r(); }; }));
  op("m", { refresh: true }); await tick();
  op("m", { edit: { context: "Pendant" } }); await tick();
  end(); await tick(); reads.shift()!(); await tick();
  expect(shown()).toBe("Pendant");
});
