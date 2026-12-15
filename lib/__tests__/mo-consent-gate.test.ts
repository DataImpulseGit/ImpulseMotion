import { beforeEach, describe, expect, it, vi } from "vitest";

/** A board and the prepared actions in memory: the tools read their proof here, as on the server. */
const db = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  cards: [] as Array<Record<string, unknown>>,
  actions: [] as Array<{ id: string; createdById: string; alertClientId: string; clientName: string; status: string; createdAt: Date }>,
  run: null as Record<string, unknown> | null,
  copies: [] as Array<Record<string, unknown>>,
}));
const executeAction = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => { void _args; return { ok: true as const, action: { status: "done", operations: [{ status: "done", readBack: "9876543210" }], hqProject: null } }; }));
const generatePass = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => { void _args; return { run: { costUsd: 0.12, driveLink: null }, assets: [], remaining: 0, failed: 0 }; }));
const confirmPublish = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => { void _args; return { operations: [], hqProject: null }; }));

vi.mock("@/lib/prisma", () => ({ prisma: {
  moBoard: {
    findUnique: async () => ({ id: "b1", messagesJson: JSON.stringify(db.messages), cardsJson: JSON.stringify(db.cards) }),
    update: async ({ data }: { data: { cardsJson?: string } }) => { if (data.cardsJson) db.cards = JSON.parse(data.cardsJson) as typeof db.cards; },
  },
  pilotAction: { findFirst: async ({ where }: { where: { id?: string; createdById: string } }) => [...db.actions].filter((a) => a.createdById === where.createdById && (!where.id || a.id === where.id)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null },
  user: { findUnique: async () => ({ name: "Mel", email: "mel@x.fr" }) },
  alertClient: { findUnique: async () => ({ hqSlug: null }) },
} }));
vi.mock("@/lib/pilot/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), executeAction, pilotWritesOpen: () => true, hqProjectOf: async () => "naturalia" }));
vi.mock("@/lib/creas/publish", () => ({ confirmPublish, preparePublish: vi.fn(), publishTargets: vi.fn() }));
vi.mock("@/lib/creas/factory", () => { class FactoryError extends Error {} return { FactoryError, generatePass, loadRun: async () => db.run, runCopies: async () => db.copies, loadRunTemplates: async () => [], createRun: vi.fn(), createVariationRun: vi.fn(), proposeCopies: vi.fn(), updateCopies: vi.fn() }; });

import { runMoTool, type MoToolContext } from "@/lib/mo/tools";
import { announcedImages, generationGate } from "@/lib/mo/consent-gate";
import { consentSince, saidAt, type MoVia } from "@/lib/mo/consent";
import { asksToGenerate, isStopOrder, parseFactoryIntent, parseFollowUpIntent } from "@/lib/mo/intents";
import type { MoMessage } from "@/lib/mo/model";

const now = Date.now();
const at = (s: number) => new Date(now + s * 1000).toISOString();
const user = (content: string, s: number, via?: MoVia) => ({ role: "user", content, at: at(s), ...(via ? { via } : {}) });
const mo = (say: string, s: number) => ({ role: "assistant", content: say, say, at: at(s) });
const client = { id: "d1", clientId: "c1", name: "Naturalia", dashboardId: "d1", hqSlug: "naturalia", aliasIds: [], dashboardIds: [], accounts: [{ platform: "meta", id: "123", name: "Naturalia" }] };
const ctx = { userId: "u1", boardId: "b1", role: "consultant", email: null, name: "Mel", registry: { scope: {}, clients: [client] } } as unknown as MoToolContext;

beforeEach(() => {
  db.messages = []; db.cards = [];
  db.actions = [{ id: "act1", createdById: "u1", alertClientId: "c1", clientName: "Naturalia", status: "draft", createdAt: new Date(now - 60_000) }];
  db.run = { id: "run1", alertClientId: "c1", clientName: "Naturalia", status: "approved", templateIdsJson: "[]" };
  db.copies = [{ id: "k1", status: "approved", updatedAt: new Date(now - 60_000) }];
  executeAction.mockClear(); generatePass.mockClear(); confirmPublish.mockClear();
});

const WEAK = ["oui", "ok", "vas-y", "c'est bon", "d'accord"];
const confirm = { client: "Naturalia", confirm: true, actionId: "act1" };

describe("meta_publish_ad : confirm=true n'est pas une preuve", () => {
  it("refuse sans message de la personne, ou sans accord", async () => {
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/pas encore répondu/);
    db.messages = [user("montre les créas de LPEV", -10)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/accord/);
    expect(executeAction).not.toHaveBeenCalled();
  });
  it("refuse la demande d'origine : l'accord vient après la préparation", async () => {
    db.messages = [user("publie la première", -90)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/pas encore répondu/);
    expect(executeAction).not.toHaveBeenCalled();
  });
  for (const via of ["voice", "conversation"] as const) it(`un « oui » entendu (${via}) ne publie jamais, et pose le bouton à cliquer, une seule fois`, async () => {
    for (const t of WEAK) { db.messages = [user(t, -10, via)]; await expect(runMoTool(ctx, "meta_publish_ad", confirm), t).rejects.toThrow(/Mo, confirme/); }
    expect(executeAction).not.toHaveBeenCalled();
    const asks = db.cards.filter((c) => c.type === "ask");
    expect(asks).toHaveLength(1);
    expect(asks[0].options).toEqual(["Confirme la publication", "Annule"]);
  });
  it("accepte « Mo, confirme » dit, « oui » tapé, et le clic qui suit un « oui » entendu", async () => {
    db.messages = [user("Mo, confirme", -10, "conversation")];
    await runMoTool(ctx, "meta_publish_ad", confirm);
    db.messages = [user("oui", -10)];
    await runMoTool(ctx, "meta_publish_ad", confirm);
    db.messages = [user("oui", -20, "conversation"), mo("Clique sur Confirmer.", -15), user("Confirme la publication", -10, "click")];
    await runMoTool(ctx, "meta_publish_ad", confirm);
    expect(executeAction).toHaveBeenCalledTimes(3);
  });
  it("l'accord porte sur la dernière préparation, pas sur une plus ancienne", async () => {
    db.actions.push({ ...db.actions[0], id: "act2", createdAt: new Date(now - 30_000) });
    db.messages = [user("oui", -10)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/plus récente/);
    expect(executeAction).not.toHaveBeenCalled();
  });
  it("la préparation d'un collègue n'est pas trouvée", async () => {
    db.actions[0].createdById = "u2"; db.messages = [user("oui", -10)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/introuvable/);
  });
  it("le bouton de la carte « À publier » passe par sa propre route (clicked)", async () => {
    await runMoTool({ ...ctx, clicked: true }, "meta_publish_ad", confirm);
    expect(executeAction).toHaveBeenCalledTimes(1);
  });
});

describe("factory_publish", () => {
  const args = { run: "run1", confirm: true, actionId: "act1" };
  it("même règle", async () => {
    for (const t of WEAK) { db.messages = [user(t, -10, "conversation")]; await expect(runMoTool(ctx, "factory_publish", args), t).rejects.toThrow(/Mo, confirme/); }
    await expect(runMoTool({ ...ctx, boardId: "b1" }, "factory_publish", args)).rejects.toThrow();
    expect(confirmPublish).not.toHaveBeenCalled();
    db.messages = [user("confirme la publication", -5, "voice")];
    await runMoTool(ctx, "factory_publish", args);
    expect(confirmPublish).toHaveBeenCalledTimes(1);
  });
});

describe("factory_generate et generate_creatives : rien ne se dépense sur un « oui » entendu", () => {
  it("refuse le « oui » entendu et la validation des copys, accepte l'acte nommé et le « oui » tapé", async () => {
    for (const t of WEAK) { db.messages = [mo("Je génère 2 visuels, environ 0,12 dollars ?", -20), user(t, -10, "conversation")]; await expect(runMoTool(ctx, "factory_generate", { run: "run1" }), t).rejects.toThrow(/Mo, confirme/); }
    db.messages = [user("valide tout", -10)];
    await expect(runMoTool(ctx, "factory_generate", { run: "run1", confirm: true })).rejects.toThrow(/accord/);
    expect(generatePass).not.toHaveBeenCalled();
    for (const m of [user("génère 2 visuels", -10, "conversation"), user("Mo, confirme", -10, "voice"), user("oui", -10)]) { db.messages = [m]; await runMoTool(ctx, "factory_generate", { run: "run1" }); }
    expect(generatePass).toHaveBeenCalledTimes(3);
  });
  it("le nombre est celui qui a été annoncé, pas celui du modèle", async () => {
    db.messages = [mo("Je génère 2 visuels, environ 0,12 dollars ?", -20), user("oui", -10)];
    await expect(runMoTool(ctx, "factory_generate", { run: "run1", n: 30 })).rejects.toThrow(/pas été annoncés/);
    db.messages = [user("génère 30 visuels", -10)];
    await runMoTool(ctx, "factory_generate", { run: "run1", n: 8 });
    expect(generatePass).toHaveBeenCalledTimes(1);
  });
  it("chemin rapide : la phrase en cours fait foi, pas le tableau", async () => {
    db.messages = [user("génère 2 visuels", -10)];
    const said = (content: string, via: MoVia) => ({ ...ctx, said: { content, via, at: at(0) } });
    await expect(runMoTool(said("vas-y lance, c'est parti", "conversation"), "factory_generate", { run: "run1" })).rejects.toThrow();
    expect(generatePass).not.toHaveBeenCalled();
    await runMoTool(said("vas-y lance, c'est parti", "text"), "factory_generate", { run: "run1" });
    expect(generatePass).toHaveBeenCalledTimes(1);
  });
  it("generate_creatives ne part pas sur un « oui » entendu", async () => {
    db.messages = [user("vas-y", -10, "conversation")];
    await expect(runMoTool(ctx, "generate_creatives", { client: "Naturalia", prompt: "un visuel" })).rejects.toThrow(/Mo, confirme/);
  });
  it("une fabrique déjà lancée continue son lot", () => {
    const messages = [user("génère 20 visuels", -10)] as unknown as MoMessage[];
    expect(generationGate({ status: "generating", approvedAt: null, messages, n: 20, fallback: 2 }).ok).toBe(true);
    expect(generationGate({ status: "generating", approvedAt: null, messages: [], n: 20, fallback: 2 }).ok).toBe(false);
  });
});

describe("lectures", () => {
  it("un « oui » entendu refusé ne compte pas comme un autre échange", () => {
    const T = at(-60);
    expect(consentSince([user("oui", -20, "voice"), user("Mo, confirme", -10, "voice")] as never, "meta_publish", T, now).ok).toBe(true);
    expect(consentSince([user("montre les créas", -20, "voice"), user("oui", -10)] as never, "meta_publish", T, now)).toEqual({ ok: false, reason: "other_turn" });
  });
  it("« Mo, confirme » tel que la transcription l'écrit", () => {
    const heard = (content: string) => consentSince([{ role: "user", content, at: at(-5), via: "conversation" }], "meta_publish", at(-60), now).ok;
    for (const t of ["Mot confirme.", "M, confirme.", "Mo, confirme"]) expect(heard(t), t).toBe(true);
    for (const t of ["Confirme.", "Nous confirme", "mot", "oui"]) expect(heard(t), t).toBe(false);
  });
  it("un « oui » tapé avant la préparation, resté en attente, n'accorde rien", () => {
    const prepared = at(-5);
    expect(consentSince([{ role: "user", content: "oui", at: saidAt(20_000, now) }], "meta_publish", prepared, now)).toEqual({ ok: false, reason: "not_yet" });
    expect(consentSince([{ role: "user", content: "oui", at: saidAt(0, now) }], "meta_publish", prepared, now).ok).toBe(true);
    for (const bad of [-5000, NaN, "x", undefined]) expect(saidAt(bad, now)).toBe(new Date(now).toISOString());
  });
  it("nombres annoncés : les prix ne comptent pas", () => {
    expect(announcedImages(["Je génère 2 visuels, environ 0,12 dollars ?"], 2)).toBe(2);
    expect(announcedImages(["douze images"], 2)).toBe(12);
    expect(announcedImages([null, "oui"], 2)).toBe(2);
  });
  it("« ne lance pas la génération » ne lance rien", () => {
    expect(parseFactoryIntent("ne lance pas la génération")).toBeNull();
    expect(asksToGenerate("ne génère pas les visuels")).toBe(false);
    expect(asksToGenerate("génère les visuels")).toBe(true);
  });
  it("« arrête », « stop », « coupe » seuls ne coupent aucune créa ; « coupe la deuxième » oui", () => {
    for (const t of ["arrête", "Arrête.", "stop", "stop stop", "Mo, stop", "coupe", "chut", "tais-toi", "arrête ça", "stoppe", "arrête de parler", "ça suffit"]) { expect(parseFollowUpIntent(t), t).toBeNull(); expect(isStopOrder(t), t).toBe(true); }
    expect(parseFollowUpIntent("coupe la deuxième")).toMatchObject({ kind: "verdict", verdict: "cut", target: { which: "index", index: 1 } });
    for (const t of ["coupe la deuxième", "arrête la campagne", "coupe celle-ci", "stop loss"]) expect(isStopOrder(t), t).toBe(false);
  });
});
