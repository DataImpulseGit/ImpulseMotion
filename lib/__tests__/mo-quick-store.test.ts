/**
 * A slow quick turn (« fais le monthly de B », 10 to 40 s of readings) while
 * the board lives on: what the person types and what Mo writes in another card
 * meanwhile must still be there when the turn is stored. The route itself is
 * called, with the platforms replaced by a promise the test opens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  row: { id: "board000001", title: "Page", userId: "u1", cardsJson: "[]", messagesJson: "[]" },
  beforeWrite: null as null | (() => void),
  tool: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: { findUnique: async () => ({ role: "consultant", email: "a@impulse-analytics.com", name: "A" }) },
  moBoard: {
    findUnique: async () => ({ ...h.row }), findFirst: async () => ({ ...h.row }),
    update: async ({ data }: { data: object }) => Object.assign(h.row, data),
    updateMany: async ({ where, data }: { where: Record<string, string>; data: object }) => {
      const meanwhile = h.beforeWrite; h.beforeWrite = null; meanwhile?.();
      for (const k of ["cardsJson", "messagesJson"] as const) if (k in where && where[k] !== h.row[k]) return { count: 0 };
      Object.assign(h.row, data); return { count: 1 };
    },
  },
} }));
vi.mock("@/lib/auth-helpers", () => ({ requireStaff: async () => ({ session: { userId: "u1", role: "consultant" } }) }));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({}) }));
vi.mock("@/lib/clients/registry", () => ({ listClientRegistry: async () => [{ id: "dash_nat", name: "Naturalia", clientId: "dash_nat", aliasIds: [], dashboardIds: [], accounts: [] }, { id: "dash_leg", name: "Cours Legendre", clientId: "dash_leg", aliasIds: [], dashboardIds: [], accounts: [] }] }));
vi.mock("@/lib/ai-jobs", () => ({ runningJobOf: async () => null }));
vi.mock("@/lib/mo/turns", () => ({ recordMoTurn: async () => "t1" }));
vi.mock("@/lib/mo/tools", async (orig) => ({ ...(await orig<object>()), runMoTool: h.tool }));

import { POST } from "@/app/api/mo/[id]/quick/route";
import { appendMoAction, parseMoCards, storeMoQuickTurn, updateMoCard } from "@/lib/mo/thread";
import { applyMonthlyEdit, sanitizeMonthlyDoc, type MonthlyEdit } from "@/lib/mo/monthly";
import type { MoCard, MoCardSpec } from "@/lib/mo/model";

const doc = (clientId: string, clientName: string) => sanitizeMonthlyDoc({ clientId, clientName, month: "2026-11", writing: { state: "running", at: "x" }, sections: [{ id: "meta", kind: "channel", platform: "meta", lists: {} }] })!;
const A = { id: "cardA", type: "monthly", title: "Monthly Naturalia", x: 0, y: 0, w: 900, h: 700, turn: 0, at: "2026-12-15T09:00:00Z", doc: doc("dash_nat", "Naturalia") } as unknown as MoCard;
const edit = (e: MonthlyEdit, by?: "mo") => updateMoCard("board000001", "cardA", (c) => (c.type === "monthly" ? { ...c, doc: applyMonthlyEdit(c.doc, e, by) } : null));
const ask = (message: string) => POST(new NextRequest("http://app.test/api/mo/board000001/quick", { method: "POST", body: JSON.stringify({ message }) }), { params: Promise.resolve({ id: "board000001" }) });
const board = () => parseMoCards(h.row.cardsJson);
const docA = () => (board().find((c) => c.id === "cardA") as Extract<MoCard, { type: "monthly" }>).doc;

beforeEach(() => { h.row.cardsJson = JSON.stringify([A]); h.row.messagesJson = "[]"; h.beforeWrite = null; h.tool.mockReset(); });

describe("un tour rapide lent n'efface rien de ce qui s'est écrit pendant", () => {
  const monthlyB: MoCardSpec = { type: "monthly", clientId: "dash_leg", clientName: "Cours Legendre", title: "Monthly Cours Legendre", doc: doc("dash_leg", "Cours Legendre") };
  it.each([
    ["fais le monthly de Cours Legendre", { month: "2026-11", card_specs: [monthlyB] }, "monthly"],
    ["montre les créas de Cours Legendre de cette semaine", { count: 1, card_specs: [{ type: "creatives", title: "Créas", items: [{ name: "UGC", metrics: {} }] }] }, "creatives"],
  ])("%s", async (message, result, type) => {
    let open = () => {}; let started = () => {};
    const reading = new Promise<void>((r) => { started = r; });
    h.tool.mockImplementation(() => { started(); return new Promise((ok) => { open = () => ok(result); }); });
    const answer = ask(message);
    await reading;
    await edit({ context: "Soldes du 12 au 20" });
    await edit({ title: { section: "meta", value: "Novembre tient le coût" } }, "mo");
    await edit({ writing: { state: "done", at: "y" } });
    await appendMoAction("board000001", { kind: "monthly", cardIds: ["cardA"], label: "Textes proposés" });
    open();
    const res = (await answer)!; expect(res.status).toBe(200);
    const said = await res.json() as { cards: MoCard[]; cardIds: string[] };
    expect(docA()).toMatchObject({ context: "Soldes du 12 au 20", writing: { state: "done" } });
    expect(docA().sections[0].title).toBe("Novembre tient le coût");
    expect(board().filter((c) => c.id !== "cardA").map((c) => c.type)).toContain(type);
    expect(said.cardIds.length).toBeGreaterThan(0);
    // What the browser shows is what was stored.
    expect(said.cards).toEqual(board());
    const thread = JSON.parse(h.row.messagesJson) as Array<{ role: string; content: string }>;
    expect(thread.map((m) => m.role)).toEqual(["action", "user", "assistant"]); expect(thread[1].content).toBe(message);
  });

  it("un texte arrivé entre la relecture et l'écriture : le tour est reposé sur le nouveau tableau, une seule fois", async () => {
    h.beforeWrite = () => { h.row.cardsJson = JSON.stringify([{ ...A, doc: applyMonthlyEdit((A as Extract<MoCard, { type: "monthly" }>).doc, { context: "Au dernier moment" }) }]); };
    const out = await storeMoQuickTurn("board000001", { userText: "x", askedAt: "a", text: '```mo\n{"say":"Voilà.","cards":[]}\n```', specs: [{ type: "note", title: "N", text: "n" } as unknown as MoCardSpec], at: "b" });
    expect(out?.say).toBe("Voilà.");
    expect(docA().context).toBe("Au dernier moment");
    expect(board().filter((c) => c.type === "note")).toHaveLength(1); expect(JSON.parse(h.row.messagesJson)).toHaveLength(2);
  });
});
