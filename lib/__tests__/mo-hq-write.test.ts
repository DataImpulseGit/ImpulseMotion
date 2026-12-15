/**
 * Writing in HQ from Mo (lib/mo/hq-write.ts) with a fake relay and a fake
 * board: nothing leaves without the agreement of the person to the very text
 * that was shown, and an agreement is used once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { cancelHqWrite, confirmHqWrite, prepareHqWrite, type HqWriteDeps } from "@/lib/mo/hq-write";
import { HQ_WRITE_LOST_MS, applyCardUpdates, describeCards, hqOutcomeUnknown, parseMoAnswer, type MoCard, type MoCardSpec, type MoMessage } from "@/lib/mo/model";
import { hqConfirmTarget } from "@/lib/mo/hq-draft";
import { parseActRequest } from "@/lib/mo/act";

const T0 = Date.parse("2026-12-15T10:00:00Z");
let clock = T0;
let cards: MoCard[] = [];
let messages: MoMessage[] = [];
let sent: Array<{ op: string; tool: string; args: Record<string, unknown>; at?: string }> = [];
let fail: string | null = null;
let journal: string[] = [];
let forgotten: string[] = [];
let race: (() => void) | null = null;
const deps: HqWriteDeps = {
  relay: async (op, input, at) => { sent.push({ op, ...input, at }); if (op === "write" && fail) throw new Error(fail); return op === "check" ? { result: { tool: input.tool, args: { ...input.args, company: "impulse-analytics" } }, at: "http://relay" } : { result: { result: "ok" }, at: "http://relay" }; },
  loadBoard: async () => ({ cardsJson: JSON.stringify(cards), messagesJson: JSON.stringify(messages) }),
  post: async (spec: MoCardSpec) => { const id = `card${cards.length + 1}`; cards.push({ ...spec, id, x: 0, y: 0, w: 1, turn: 0, at: new Date(clock).toISOString() } as MoCard); return id; },
  swapCards: async (before, after) => { const r = race; race = null; r?.(); if (before !== JSON.stringify(cards)) return false; cards = JSON.parse(after); return true; },
  journal: async (_ids, label) => { journal.push(label); },
  forgetBrief: async (p) => { forgotten.push(p); },
  now: () => clock,
};
const writes = () => sent.filter((s) => s.op === "write");
const say = (content: string, via?: "text" | "voice" | "conversation" | "click") => { clock += 20_000; messages.push({ role: "user", content, at: new Date(clock).toISOString(), ...(via ? { via } : {}) }); };
const ARGS = { project: "naturalia", slug: "point-decembre", content: "Budget validé à 12 000 €." };
const prepare = (args: Record<string, unknown> = ARGS, tool = "hq_project_journal_append") => prepareHqWrite(deps, { tool, args, client: { id: "c1", name: "Naturalia" } });

beforeEach(() => { clock = T0; cards = []; sent = []; fail = null; journal = []; forgotten = []; race = null; messages = [{ role: "user", content: "note dans HQ que le budget est validé", at: new Date(T0 - 5000).toISOString() }]; });

describe("écriture HQ en deux temps", () => {
  it("prépare sans rien écrire, et montre ce qui partirait exactement", async () => {
    const r = await prepare();
    expect(writes()).toEqual([]);
    expect(cards[0].hqDraft).toMatchObject({ tool: "hq_project_journal_append", args: { ...ARGS, company: "impulse-analytics" }, status: "to_confirm" });
    expect(r.posted).toContain("RIEN n'est encore écrit");
    expect(describeCards(cards)).toContain("PAS ENCORE écrite");
  });
  it("refuse sans accord : même tour, micro, réserve, autre sujet, trop tard", async () => {
    const { posted_card: cardId } = await prepare();
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/pas encore répondu/);
    const base = [...messages]; const t = clock;
    for (const [text, via, re] of [["oui", "voice", /micro ne suffit pas/], ["vas-y", "conversation", /micro ne suffit pas/], ["oui mais change le montant", "text", /réserve/], ["montre les créas de LPEV", "text", /pas un accord/]] as const) {
      messages = [...base]; clock = t; say(text, via);
      await expect(confirmHqWrite(deps, { cardId }), text).rejects.toThrow(re);
    }
    messages = [...base]; clock = t + 31 * 60_000; say("oui");
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/30 minutes/);
    expect(sent.filter((s) => s.op !== "check")).toEqual([]);
    expect(sent).toHaveLength(1); // the check of the preparation: a refusal calls nothing
  });
  it("« oui » tapé, ou l'acte nommé à la voix : écrit une fois, la fiche du client est relue", async () => {
    for (const [text, via] of [["oui", "text"], ["confirme l'enregistrement dans HQ", "voice"]] as const) {
      cards = []; sent = []; forgotten = []; journal = [];
      const { posted_card: cardId } = await prepare();
      say(text, via);
      const r = await confirmHqWrite(deps, { cardId });
      expect(writes()).toEqual([{ op: "write", tool: "hq_project_journal_append", args: { ...ARGS, company: "impulse-analytics" }, at: "http://relay" }]);
      expect(r.card.hqDraft?.status).toBe("done");
      expect(forgotten).toEqual(["naturalia"]);
      expect(journal).toEqual(["HQ : journal du client enregistré (Naturalia)"]);
      await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/ne sert qu'une fois/);
      expect(writes()).toHaveLength(1);
    }
  });
  it("un contenu modifié demande un nouvel accord", async () => {
    const { posted_card: cardId } = await prepare();
    say("oui");
    await expect(confirmHqWrite(deps, { cardId, expect: { args: { ...ARGS, content: "Budget validé à 20 000 €." } } })).rejects.toThrow(/montré à la personne/);
    await expect(confirmHqWrite(deps, { cardId, expect: { tool: "hq_knowledge_capture" } })).rejects.toThrow(/montré à la personne/);
    const kept = structuredClone(cards);
    cards[0].hqDraft!.args.content = "autre chose";
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/a changé/);
    // The model rewrites the card: the draft goes with it.
    cards = applyCardUpdates(kept, parseMoAnswer('```mo\n{"say":"x","update":[{"id":"' + cardId + '","type":"note","title":"x","markdown":"y","hqDraft":{"tool":"hq_files_delete"}}]}\n```'), 1, "t").cards;
    expect(cards[0].hqDraft).toBeUndefined();
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/pas \(ou plus\)/);
    expect(writes()).toEqual([]);
  });
  it("le modèle ne peut pas fabriquer une carte déjà préparée", () => {
    const a = parseMoAnswer('```mo\n{"say":"x","cards":[{"type":"note","title":"x","markdown":"y","hqDraft":{"tool":"t","args":{},"digest":"d","status":"to_confirm","preparedAt":"2026-12-15T10:00:00Z"}}]}\n```');
    expect(a.cards).toHaveLength(1);
    expect(a.cards[0].hqDraft).toBeUndefined();
  });
  it("le clic vaut pour le texte affiché, pas pour un autre", async () => {
    const { posted_card: cardId } = await prepare();
    await expect(confirmHqWrite(deps, { cardId, clicked: { digest: "0".repeat(32) } })).rejects.toThrow(/a changé/);
    await confirmHqWrite(deps, { cardId, clicked: { digest: cards[0].hqDraft!.digest } });
    expect(writes()).toHaveLength(1);
  });
  it("deux confirmations en même temps : une seule écriture", async () => {
    const { posted_card: cardId } = await prepare();
    const clicked = { digest: cards[0].hqDraft!.digest };
    const r = await Promise.allSettled([confirmHqWrite(deps, { cardId, clicked }), confirmHqWrite(deps, { cardId, clicked })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  });
  it("une carte déplacée au même moment ne fait pas perdre l'accord", async () => {
    const { posted_card: cardId } = await prepare();
    race = () => { cards[0].x = 99; };
    const r = await confirmHqWrite(deps, { cardId, clicked: { digest: cards[0].hqDraft!.digest } });
    expect(r.card).toMatchObject({ x: 99, hqDraft: { status: "done" } });
  });
  it("un échec n'est jamais renvoyé tout seul", async () => {
    const { posted_card: cardId } = await prepare();
    fail = "pas de réponse à temps"; say("oui");
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/n'a pas abouti/);
    expect(cards[0].hqDraft).toMatchObject({ status: "failed", error: "pas de réponse à temps" });
    fail = null;
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/refais-la/);
    expect(writes()).toHaveLength(1);
  });
  it("deux préparations en attente : un « oui » ne choisit pas, le clic si", async () => {
    const { posted_card: first } = await prepare();
    const { posted_card: second } = await prepare({ title: "t", body: "b" }, "hq_knowledge_capture");
    say("oui");
    for (const cardId of [first, second]) await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/Plusieurs choses/);
    await confirmHqWrite(deps, { cardId: first, clicked: { digest: cards[0].hqDraft!.digest } });
    expect(writes().map((w) => w.tool)).toEqual(["hq_project_journal_append"]);
  });
  describe("texte corrigé avant l'accord", () => {
    const V2 = { ...ARGS, content: "Budget validé." };
    /** v1 shown, « enlève la dernière phrase », v2 shown. */
    const corrected = async (tool?: string, a: Record<string, unknown> = ARGS, b: Record<string, unknown> = V2) => {
      const { posted_card: v1 } = await prepare(a, tool);
      const digest = cards[0].hqDraft!.digest;
      say("enlève la dernière phrase"); clock += 5000;
      const r = await prepare(b, tool);
      clock += 1000;
      return { v1, v2: r.posted_card, digest, r };
    };
    it("la nouvelle version ferme l'ancienne ; « oui » tapé et « Mo, confirme » dit écrivent la nouvelle, une fois", async () => {
      for (const [text, via] of [["oui", "text"], ["Mo, confirme", "conversation"]] as const) {
        cards = []; sent = []; clock = T0;
        messages = messages.slice(0, 1);
        const { v1, v2, r } = await corrected();
        expect(r.replaced_cards).toEqual([v1]);
        expect(cards[0]).toMatchObject({ title: "Remplacé par une version corrigée", hqDraft: { status: "cancelled", replacedBy: v2 } });
        expect(cards[1].hqDraft?.status).toBe("to_confirm");
        expect(describeCards(cards)).toContain(`remplacée par la carte ${v2}`);
        expect(hqConfirmTarget(text, cards, via, clock)).toBe(v2);
        say(text, via);
        await confirmHqWrite(deps, { cardId: v2 });
        await expect(confirmHqWrite(deps, { cardId: v2 })).rejects.toThrow(/ne sert qu'une fois/);
        expect(writes().map((w) => w.args.content)).toEqual([V2.content]);
      }
    });
    it("un clic sur l'ancienne carte est refusé et n'appelle rien", async () => {
      const { v1, digest } = await corrected();
      const before = sent.length;
      await expect(confirmHqWrite(deps, { cardId: v1, clicked: { digest } })).rejects.toThrow(/version corrigée/);
      // Even when the old card could not be closed (the board kept moving): the newer one is enough.
      cards[0].hqDraft = { ...cards[0].hqDraft!, status: "to_confirm" }; delete cards[0].hqDraft.replacedBy;
      await expect(confirmHqWrite(deps, { cardId: v1, clicked: { digest } })).rejects.toThrow(/version corrigée/);
      expect(sent).toHaveLength(before);
    });
    it("une correction posée pendant la vérification arrête l'ancien texte", async () => {
      const { posted_card: v1 } = await prepare();
      const digest = cards[0].hqDraft!.digest;
      const slow: HqWriteDeps = { ...deps, relay: async (op, input, at) => { const r = await deps.relay(op, input, at); if (op === "check") { clock += 1000; await prepare(V2); } return r; } };
      await expect(confirmHqWrite(slow, { cardId: v1, clicked: { digest } })).rejects.toThrow(/version corrigée/);
      expect(writes()).toEqual([]);
    });
    it("même fichier, même skill : remplacé ; autre client, autre fichier : les deux attendent", async () => {
      for (const [tool, a, b, replaced] of [
        ["hq_files_update", { path: "projects/a/x.md", content: "1" }, { path: "projects/a/x.md", content: "2" }, true],
        ["hq_skill_update", { skillUid: "skl_1", instructionText: "1" }, { skillUid: "skl_1", instructionText: "2" }, true],
        ["hq_files_update", { path: "projects/a/x.md", content: "1" }, { path: "projects/a/y.md", content: "1" }, false],
        ["hq_project_journal_append", ARGS, { ...ARGS, project: "lpev" }, false],
        ["hq_knowledge_capture", { body: "1" }, { body: "2" }, false],
      ] as const) {
        cards = [];
        await corrected(tool, a, b);
        expect(cards.map((c) => c.hqDraft?.status), `${tool} ${JSON.stringify(b)}`).toEqual([replaced ? "cancelled" : "to_confirm", "to_confirm"]);
      }
    });
    it("replaces désigne l'ancienne carte quand la cible ne le dit pas ; une carte inconnue est refusée avant de rien poser", async () => {
      const { posted_card: v1 } = await prepare({ title: "Budget", body: "1" }, "hq_knowledge_capture");
      const input = { tool: "hq_knowledge_capture", args: { title: "Budget 2027", body: "2" } };
      await expect(prepareHqWrite(deps, { ...input, replaces: "inconnue" })).rejects.toThrow(/replaces/);
      expect(cards).toHaveLength(1);
      const r = await prepareHqWrite(deps, { ...input, replaces: v1 });
      expect(r.replaced_cards).toEqual([v1]);
      expect(cards.map((c) => c.hqDraft?.status)).toEqual(["cancelled", "to_confirm"]);
    });
    it("l'ancienne reste en attente tant que la nouvelle n'est pas posée", async () => {
      await prepare();
      await expect(prepareHqWrite({ ...deps, post: async () => null }, { tool: "hq_project_journal_append", args: V2 })).rejects.toThrow(/pas pu être posée/);
      expect(cards[0].hqDraft?.status).toBe("to_confirm");
    });
  });
  it("un envoi coupé en route finit en « résultat inconnu », jamais renvoyé", async () => {
    const { posted_card: cardId } = await prepare();
    const clicked = { digest: cards[0].hqDraft!.digest };
    // The application stops during the write: nothing after it runs.
    void confirmHqWrite({ ...deps, relay: (op, input, at) => (op === "write" ? new Promise(() => undefined) : deps.relay(op, input, at)) }, { cardId, clicked });
    await vi.waitFor(() => expect(cards[0].hqDraft?.status).toBe("writing"));
    const d = cards[0].hqDraft!;
    expect([hqOutcomeUnknown(d, clock + 1000), hqOutcomeUnknown(d, clock + HQ_WRITE_LOST_MS + 1)]).toEqual([false, true]);
    await expect(confirmHqWrite(deps, { cardId, clicked })).rejects.toThrow(/déjà en cours/);
    clock += HQ_WRITE_LOST_MS + 1;
    await expect(confirmHqWrite(deps, { cardId, clicked })).rejects.toThrow(/Vérifie dans HQ/);
    expect(writes()).toEqual([]);
  });
  it("un « oui » tapé passe sans modèle seulement quand c'est la seule chose en attente", async () => {
    const { posted_card: id } = await prepare();
    const t = (text: string, via?: "voice" | "text") => hqConfirmTarget(text, cards, via, clock + 1000);
    expect([t("oui"), t("oui", "voice"), t("confirme l'enregistrement dans HQ", "voice"), t("montre les créas")]).toEqual([id, null, id, null]);
    expect(hqConfirmTarget("oui", cards, "text", clock + 31 * 60_000)).toBeNull();
    const ask = { id: "q1", type: "ask", title: "?", question: "?", options: ["a", "b"], x: 0, y: 0, w: 1, turn: 1, at: new Date(clock + 500).toISOString() } as MoCard;
    expect(hqConfirmTarget("oui", [...cards, ask], "text", clock + 1000)).toBeNull();
    await prepare({ title: "t", body: "b" }, "hq_knowledge_capture");
    expect(t("oui")).toBeNull();
  });
  describe("la phrase nomme une destination", () => {
    const VIAS = ["text", "voice", "conversation"] as const;
    /** One attempt on a fresh board: the target of the quick path, then what the server does with the card. */
    const attempt = async (text: string, via: (typeof VIAS)[number], prep: () => Promise<{ posted_card: string }> = () => prepare()) => {
      cards = []; sent = []; clock = T0; messages = messages.slice(0, 1);
      const { posted_card: cardId } = await prep();
      const target = hqConfirmTarget(text, cards, via, clock + 20_000);
      say(text, via);
      const error = await confirmHqWrite(deps, { cardId }).then(() => null, (e: Error) => e.message);
      return { cardId, target, error };
    };
    it("un autre client que celui de la carte : pas d'accord, rien ne part", async () => {
      for (const text of ["ajoute-le au journal de LPEV", "ajoute ça au journal de LPEV", "Mo, note ça dans le journal de LPEV", "mets-le à la fiche de LPEV", "oui, ajoute-le au journal du client LPEV", "ajoute-le au journal de Naturalia et LPEV", "ajoute-le au journal d'Orange"]) for (const via of VIAS) {
        const r = await attempt(text, via);
        expect(r.target, `${text} / ${via}`).toBeNull();
        expect(r.error, `${text} / ${via}`).toMatch(/préparé pour Naturalia/);
        expect(sent.map((s) => s.op)).toEqual(["check"]); // the preparation only
        expect(cards[0].hqDraft?.status).toBe("to_confirm");
      }
      // The click on the card shown still writes.
      await confirmHqWrite(deps, { cardId: cards[0].id, clicked: { digest: cards[0].hqDraft!.digest } });
      expect(writes()).toHaveLength(1);
    });
    it("la phrase traitée sans modèle, pas encore au tableau, suit la même règle", async () => {
      const { posted_card: cardId } = await prepare();
      clock += 20_000;
      await expect(confirmHqWrite(deps, { cardId, said: { content: "ajoute-le au journal de LPEV", via: "conversation", at: new Date(clock).toISOString() } })).rejects.toThrow(/préparé pour Naturalia/);
      expect(writes()).toEqual([]);
    });
    it("le bon client, aucun client ou un mot générique : écrit une fois", async () => {
      for (const text of ["ajoute-le au journal de Naturalia", "ajoute-le au journal", "mets-le à la fiche du client", "mets-le à la fiche du client Naturalia", "ajoute-le au journal du projet", "note ça dans le journal du dossier", "ajoute-le au journal de l'agence", "Mo, confirme"]) for (const via of VIAS) {
        const r = await attempt(text, via);
        expect([r.target, r.error], `${text} / ${via}`).toEqual([r.cardId, null]);
        await expect(confirmHqWrite(deps, { cardId: r.cardId })).rejects.toThrow(/ne sert qu'une fois/);
        expect(writes()).toHaveLength(1);
      }
    });
    it("nom du client ou dossier, tirets, accents et « du » compris", async () => {
      const barth = () => prepareHqWrite(deps, { tool: "hq_project_journal_append", args: { ...ARGS, project: "hotel-st-barth" }, client: { id: "c2", name: "Le Barthélemy" } });
      for (const text of ["ajoute-le au journal du Barthélemy", "ajoute-le au journal de Le Barthélemy", "ajoute-le au journal de hotel st barth"]) expect((await attempt(text, "voice", barth)).error, text).toBeNull();
      expect((await attempt("ajoute-le au journal de Naturalia", "voice", barth)).error).toMatch(/préparé pour Le Barthélemy/);
    });
    it("une carte sans client ne reçoit pas l'accord d'une phrase qui en nomme un", async () => {
      const r = await attempt("ajoute-le à la fiche de Naturalia", "text", () => prepareHqWrite(deps, { tool: "hq_knowledge_capture", args: { title: "t", body: "b" } }));
      expect(r.target).toBeNull();
      expect(r.error).toMatch(/aucun client/);
      expect(writes()).toEqual([]);
    });
  });
  it("annuler ferme la préparation", async () => {
    const { posted_card: cardId } = await prepare();
    await cancelHqWrite(deps, cardId);
    say("oui");
    await expect(confirmHqWrite(deps, { cardId })).rejects.toThrow(/plus valable/);
    expect(writes()).toEqual([]);
  });
  it("la demande du navigateur est vérifiée", () => {
    expect(parseActRequest({ action: "hq_confirm", cardId: "card1", digest: "a".repeat(32) })).toEqual({ action: "hq_confirm", cardId: "card1", digest: "a".repeat(32) });
    expect(parseActRequest({ action: "hq_confirm", cardId: "card1" })).toHaveProperty("error");
    expect(parseActRequest({ action: "hq_cancel", cardId: "../x" })).toHaveProperty("error");
  });
});
