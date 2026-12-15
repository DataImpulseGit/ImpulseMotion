import { beforeEach, describe, expect, it, vi } from "vitest";

/** A board and the prepared actions in memory: the tools read their proof here, as on the server. */
const db = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  cards: [] as Array<Record<string, unknown>>,
  actions: [] as Array<{ id: string; createdById: string; alertClientId: string; clientName: string; status: string; createdAt: Date }>,
  settings: new Map<string, string>(),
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
  appSetting: {
    findUnique: async ({ where }: { where: { key: string } }) => (db.settings.has(where.key) ? { valueJson: db.settings.get(where.key)! } : null),
    create: async ({ data }: { data: { key: string; valueJson: string } }) => { if (db.settings.has(data.key)) throw new Error("P2002"); db.settings.set(data.key, data.valueJson); },
    updateMany: async ({ where, data }: { where: { key: string; valueJson: string }; data: { valueJson: string } }) => { if (db.settings.get(where.key) !== where.valueJson) return { count: 0 }; db.settings.set(where.key, data.valueJson); return { count: 1 }; },
  },
  creativeTemplate: { create: async ({ data }: { data: object }) => ({ id: "t1", ...data }), findFirst: async () => null },
  user: { findUnique: async () => ({ name: "Mel", email: "mel@x.fr" }) },
  alertClient: { findUnique: async () => ({ hqSlug: null }) },
} }));
vi.mock("@/lib/pilot/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), executeAction, pilotWritesOpen: () => true, hqProjectOf: async () => "naturalia" }));
vi.mock("@/lib/creas/publish", () => ({ confirmPublish, preparePublish: vi.fn(), publishTargets: vi.fn() }));
vi.mock("@/lib/creas/factory", () => { class FactoryError extends Error {} return { FactoryError, generatePass, loadRun: async () => db.run, runCopies: async () => db.copies, loadRunTemplates: async () => [], createRun: vi.fn(), createVariationRun: vi.fn(), proposeCopies: vi.fn(), updateCopies: vi.fn() }; });

import { runMoTool, type MoToolContext } from "@/lib/mo/tools";
import { announcedImages, claimCreation, creativesGate, generationGate } from "@/lib/mo/consent-gate";
import { consentSince, saidAt, type MoVia } from "@/lib/mo/consent";
import { asksForNewVisual, asksToGenerate, isStopOrder, parseFactoryIntent, parseFollowUpIntent } from "@/lib/mo/intents";
import type { MoMessage } from "@/lib/mo/model";

const now = Date.now();
const at = (s: number) => new Date(now + s * 1000).toISOString();
const user = (content: string, s: number, via?: MoVia) => ({ role: "user", content, at: at(s), ...(via ? { via } : {}) });
const mo = (say: string, s: number) => ({ role: "assistant", content: say, say, at: at(s) });
const client = { id: "d1", clientId: "c1", name: "Naturalia", dashboardId: "d1", hqSlug: "naturalia", aliasIds: [], dashboardIds: [], accounts: [{ platform: "meta", id: "123", name: "Naturalia" }] };
const ctx = { userId: "u1", boardId: "b1", role: "consultant", email: null, name: "Mel", registry: { scope: {}, clients: [client] } } as unknown as MoToolContext;

/** The card the server laid when the publication was prepared. */
const shown = (actionId = "act1") => ({ id: `c_${actionId}`, type: "action", kind: "publish", actionId, status: "to_confirm", title: "À publier", x: 0, y: 0, w: 1, turn: 0, at: at(-60) });
const askCard = (question: string, s: number, options = ["Oui", "Non"]) => ({ id: `q${s}`, type: "ask", title: "?", question, options, x: 0, y: 0, w: 1, turn: 0, at: at(s) });

beforeEach(() => {
  db.messages = []; db.cards = [shown()]; db.settings.clear();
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
    for (const m of [user("oui", -10), user("Mo, confirme", -10, "voice")]) { db.messages = [mo("On regarde autre chose ?", -20), m]; await expect(runMoTool(ctx, "factory_generate", { run: "run1" })).rejects.toThrow(/autre question/); }
    db.cards = []; db.messages = [mo("Les copys sont validés.", -20), user("oui", -10)];
    await expect(runMoTool(ctx, "factory_generate", { run: "run1" })).rejects.toThrow(/accord/);
    for (const m of [user("génère 2 visuels", -10, "conversation"), user("Mo, confirme", -10, "voice"), user("oui", -10)]) { db.messages = [mo("Je génère 2 visuels, environ 0,12 dollars ?", -20), m]; await runMoTool(ctx, "factory_generate", { run: "run1" }); }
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

describe("un « oui » vaut pour la dernière chose demandée, et pour elle seule", () => {
  const yes = [user("oui", -10), user("ok", -10), user("Ok", -10, "click"), user("Mo, confirme", -10, "conversation")];
  it("une autre question posée depuis la préparation : refusé, et la puce nommée est posée", async () => {
    for (const m of yes) {
      db.cards = [shown()]; db.messages = [mo("C'est prêt. Je te montre aussi les créas de LPEV ?", -20), m];
      await expect(runMoTool(ctx, "meta_publish_ad", confirm), m.content).rejects.toThrow(/autre question/);
      expect(db.cards.find((c) => c.type === "ask")?.options).toEqual(["Confirme la publication", "Annule"]);
      db.cards = [shown(), askCard("Je coupe la campagne Noël ?", -15)]; db.messages = [m];
      await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/autre question/);
    }
    expect(executeAction).not.toHaveBeenCalled();
  });
  it("la question porte sur la publication, ou la phrase la nomme : accepté", async () => {
    for (const m of yes) { db.cards = [shown(), askCard("On y va ?", -20, ["Confirme la publication", "Annule"])]; db.messages = [mo("Je publie en pause dans Prospection ?", -20), m]; await runMoTool(ctx, "meta_publish_ad", confirm); }
    db.cards = [shown(), askCard("Je coupe la campagne Noël ?", -15)]; db.messages = [user("confirme la publication", -10)];
    await runMoTool(ctx, "meta_publish_ad", confirm);
    expect(executeAction).toHaveBeenCalledTimes(yes.length + 1);
    // Confirmed in words: the card says what became of it.
    expect(db.cards[0]).toMatchObject({ status: "sent", adId: "9876543210" });
  });
  it("après ce refus, le clic sur la puce nommée passe", async () => {
    db.messages = [mo("C'est prêt. Je te montre aussi les créas de LPEV ?", -30), user("oui", -20), mo("Confirme la publication ?", -15), user("Confirme la publication", -10, "click")];
    await runMoTool(ctx, "meta_publish_ad", confirm);
    expect(executeAction).toHaveBeenCalledTimes(1);
  });
  it("un texte HQ préparé après attend aussi : « oui » ne dit pas lequel", async () => {
    db.cards = [shown(), { id: "hq1", type: "note", title: "HQ", markdown: "x", x: 0, y: 0, w: 1, turn: 0, at: at(-30), hqDraft: { tool: "hq_project_journal_append", args: {}, digest: "x", status: "to_confirm", preparedAt: at(-30) } }];
    db.messages = [user("oui", -10)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/autre question/);
  });
  it("la carte du serveur n'est plus sur le tableau : rien ne part", async () => {
    db.cards = []; db.messages = [user("confirme la publication", -10)];
    await expect(runMoTool(ctx, "meta_publish_ad", confirm)).rejects.toThrow(/n'est plus sur le tableau/);
    expect(executeAction).not.toHaveBeenCalled();
  });
});

describe("generate_creatives : payant, donc demandé en clair", () => {
  const cards = (c: object[]) => c as never; const msgs = (m: object[]) => m as never;
  const gate = (m: object[], n = 4, c: object[] = []) => creativesGate({ messages: msgs(m), cards: cards(c), n, now });
  it("la phrase demande un visuel neuf : accepté, au nombre qu'elle dit", () => {
    for (const [t, n] of [["crée un visuel de Noël pour Naturalia", 1], ["Mo, génère 3 visuels pour LPEV", 3], ["fais-moi deux nouvelles images pour Naturalia", 2], ["génère des visuels pour Naturalia", 2], ["fais une bannière", 1]] as const) expect(gate([user(t, -5)]), t).toMatchObject({ ok: true, n });
  });
  it("tout le reste : refusé, quoi que dise le modèle", () => {
    for (const t of ["fais-moi voir les créas de Naturalia", "montre les visuels", "fais le point sur les créas", "fais un tableau des images", "lance l'analyse des pubs", "combien coûte créer un visuel", "ne crée pas de visuel", "résume cette page", "les chiffres de LPEV", "oui", "vas-y"]) { expect(asksForNewVisual(t), t).toBe(false); expect(gate([user(t, -5)]).ok, t).toBe(false); }
    expect(gate([])).toEqual({ ok: false, reason: "not_yet" });
    expect(gate([user("crée un visuel", -3600)])).toEqual({ ok: false, reason: "expired" });
  });
  it("un « oui » : seulement à la question qui annonce la création, et au nombre annoncé", () => {
    const q = mo("Je crée 2 visuels pour Naturalia, environ 0,12 dollars ?", -20);
    expect(gate([user("il nous faudrait du neuf", -30), q, user("oui", -5)])).toMatchObject({ ok: true, n: 2 });
    expect(gate([user("x", -30), q, user("oui", -5)], 4, [askCard("Je coupe la campagne Noël ?", -10)])).toEqual({ ok: false, reason: "ambiguous" });
    expect(gate([user("x", -30), mo("Voilà les chiffres.", -20), user("oui", -5)])).toEqual({ ok: false, reason: "none" });
    expect(gate([user("x", -30), user("Confirme la génération de 3 visuels", -5, "click")])).toMatchObject({ ok: true, n: 3 });
  });
  it("dans le navigateur, seul un clic compte : une page lue ne fait rien dépenser", async () => {
    const inBrowser = (m: object) => ({ ...m, belt: "browser" });
    expect(gate([inBrowser(user("crée un visuel", -5))])).toEqual({ ok: false, reason: "browser" });
    expect(gate([inBrowser(user("Confirme la génération", -5, "click"))]).ok).toBe(true);
    db.messages = [inBrowser(user("génère 2 visuels", -10))];
    await expect(runMoTool(ctx, "factory_generate", { run: "run1" })).rejects.toThrow(/clic/);
    await expect(runMoTool(ctx, "generate_creatives", { client: "Naturalia", prompt: "un panier" })).rejects.toThrow(/clic/);
    expect(generatePass).not.toHaveBeenCalled();
    expect(db.cards.filter((c) => c.type === "ask").length).toBeGreaterThan(0);
  });
  it("refus : la question est posée avec le nombre et la puce", async () => {
    db.messages = [user("résume la page", -10)];
    await expect(runMoTool(ctx, "generate_creatives", { client: "Naturalia", prompt: "un panier de légumes", n: 3 })).rejects.toThrow(/rien n'est lancé/);
    const ask = db.cards.find((c) => c.type === "ask");
    expect(ask).toMatchObject({ options: ["Confirme la génération de 3 visuels", "Annule"] });
    expect(ask?.question).toMatch(/3 visuels pour Naturalia.*panier de légumes/);
  });
  it("une création par phrase, même pour deux appels en même temps ; rendue si rien n'est sorti", async () => {
    const both = await Promise.all([claimCreation(ctx, at(-10)), claimCreation(ctx, at(-10))]);
    expect(both.filter((c) => c.ok)).toHaveLength(1);
    expect((await claimCreation(ctx, at(-10))).ok).toBe(false);
    const next = await claimCreation(ctx, at(-5));
    expect(next.ok).toBe(true);
    if (next.ok) await next.release();
    expect((await claimCreation(ctx, at(-5))).ok).toBe(true);
    expect((await claimCreation(ctx, at(-10))).ok).toBe(false);
  });
});

describe("keep_template : une adresse composée par le modèle ne sort pas", () => {
  it("refusée hors des plateformes, lue quand la personne a collé ce lien-là", async () => {
    const fetched = vi.fn(async () => new Response(null, { status: 404 })); vi.stubGlobal("fetch", fetched);
    const url = "https://151.101.1.69/a.png?d=secret"; const args = { imageUrl: url, body: "texte", analyse: false };
    await expect(runMoTool(ctx, "keep_template", args)).rejects.toThrow(/je ne l'ouvre pas/);
    db.messages = [mo(`Regarde ${url}`, -20), user("garde https://151.101.1.69/a.png", -10)];
    await expect(runMoTool(ctx, "keep_template", args)).rejects.toThrow(/je ne l'ouvre pas/);
    expect(fetched).not.toHaveBeenCalled();
    db.messages = [user(`garde ${url}, pour Naturalia`, -10)];
    await runMoTool(ctx, "keep_template", args);
    expect(fetched).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
