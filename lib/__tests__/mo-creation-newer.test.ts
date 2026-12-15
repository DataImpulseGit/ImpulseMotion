/** « Crée la campagne » then « non, ne la crée pas » from elsewhere than the page at work (the orb, a second tab of the app): the sentence is refused, the right goes all the same. */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ running: { id: "job1" } as { id: string } | null, count: 1, told: [] as unknown[][] }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: async () => ({ role: "ADMIN", email: "a@b.fr", name: "A" }) } } }));
vi.mock("@/lib/auth-helpers", () => ({ isStaff: () => true, requireStaff: async () => ({ session: { userId: "u_test", role: "ADMIN", user: {} } }) }));
vi.mock("@/lib/scope", async (o) => ({ ...(await o<object>()), getAccountScope: async () => ({}) }));
vi.mock("@/lib/ai-jobs", async (o) => ({ ...(await o<object>()), runningJobOf: async () => state.running, runningJobCount: async () => state.count }));
vi.mock("@/lib/mo/thread", async (o) => ({ ...(await o<object>()), loadBoard: async (id: string) => ({ id, cardsJson: "[]", messagesJson: "[]" }) }));
vi.mock("@/lib/mo/turn", async (o) => ({ ...(await o<object>()), moTurnContext: async () => ({}) }));
vi.mock("@/lib/relay-chat", async (o) => ({ ...(await o<object>()), relayNewerSentence: async (...a: unknown[]) => { state.told.push(a); } }));

import { NextRequest } from "next/server";
import { POST as chat } from "@/app/api/mo/[id]/chat/route";
import { POST as quick } from "@/app/api/mo/[id]/quick/route";

const post = async (h: (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response | undefined>, body: object) => (await h(new NextRequest("https://app.test/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "cmboard000000001" }) }))?.status;
beforeEach(() => { state.running = { id: "job1" }; state.count = 1; state.told = []; });

describe("une phrase refusée reprend quand même le droit de créer la campagne", () => {
  it("Mo répond déjà : /chat et /quick préviennent le relais avant de refuser", async () => {
    expect(await post(chat, { message: "non attends, ne crée pas la campagne", via: "voice", said: 42 })).toBe(409);
    expect(await post(quick, { message: "les créas de Naturalia cette semaine", via: "voice" })).toBe(409);
    expect(state.told).toEqual([["u_test", "cmboard000000001", 42], ["u_test", "cmboard000000001"]]);
  });
  it("trop de réponses en cours : pareil", async () => {
    state.running = null; state.count = 99;
    expect(await post(chat, { message: "ne la crée pas", via: "text" })).toBe(429);
    expect(state.told).toHaveLength(1);
  });
  it("l'orbe le signale avant tout le reste : sa propre réponse en cours, l'ordre à l'onglet, la navigation", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../components/mo/mo-dock.tsx"), "utf8");
    const send = src.slice(src.indexOf("const send = useCallback"));
    const at = (s: string) => { const i = send.indexOf(s); expect(i, s).toBeGreaterThan(0); return i; };
    for (const after of ["if (run) return;", "myChrome.order(", "parseNavIntent(", "/quick`"]) expect(at("newer: true, said: Date.now()")).toBeLessThan(at(after));
  });
});
