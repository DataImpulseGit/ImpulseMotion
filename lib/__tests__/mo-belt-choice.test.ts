/** An answer stays in the conversation that asked; a complete request keeps its belt; what a belt missed travels with the message. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ row: { id: "board0000001", title: "t", cardsJson: "[]", messagesJson: "[]" }, sent: [] as Array<{ relayBody: { sessionKey?: string; messages: Array<{ role: string; content: string }> } }> }));
vi.mock("@/lib/prisma", () => ({ prisma: { moBoard: { findUnique: async () => db.row, findFirst: async () => db.row, update: async ({ data }: { data: object }) => Object.assign(db.row, data) }, moTurn: { create: async () => ({ id: "turn" }) } } }));
vi.mock("@/lib/auth-helpers", () => ({ requireStaff: async () => ({ session: { userId: "user_abcdef", role: "admin", user: {} } }) }));
vi.mock("@/lib/ai-jobs", () => ({ runningJobCount: async () => 0, runningJobOf: async () => null, startAiJob: async (a: (typeof db.sent)[number]) => { db.sent.push(a); return { jobId: `job${db.sent.length}` }; } }));
vi.mock("@/lib/acl", () => ({ getAllowedAccountIds: async () => [] }));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({}) }));
vi.mock("@/lib/clients/registry", () => ({ listClientRegistry: async () => [] }));
vi.mock("@/lib/staff-data-scope", () => ({ staffDataScopeForAll: async () => null }));
import { missedTurns, previousTurn, type PreviousTurn } from "@/lib/mo/belt-choice";
import type { MoBelt, MoMessage } from "@/lib/mo/model";
import { appendMoAnswer } from "@/lib/mo/thread";
import { moBeltFor } from "@/lib/mo/turn";
import { POST } from "@/app/api/mo/[id]/chat/route";

beforeEach(() => { process.env.MO_BROWSER = "1"; db.sent.length = 0; db.row.messagesJson = "[]"; db.row.cardsJson = "[]"; });
afterEach(() => { delete process.env.MO_BROWSER; });

const after = (belt: MoBelt, waiting = true, options: string[] = []): PreviousTurn => ({ belt, waiting, options });
const go = (said: string, previous: PreviousTurn | null, tabShared = true) => moBeltFor(said, false, { tabShared, browserCard: tabShared, previous }).name;

const ANSWERS = ["Ventes", "Conversions", "plutôt conversions", "l'objectif ventes", "trafic", "la campagne trafic", "oui la campagne conversions", "Naturalia", "et pour La Fourche ?", "Confirme la publication", "Confirme la génération", "Mo, confirme", "Annule", "non annule",
  "oui", "non", "vas-y", "c'est bon", "la deuxième", "20 à 45 ans", "cette semaine", "TikTok", "ROAS", "oui mets-le", "pourquoi ?", "50 €", "Grand Est et Île-de-France"];
const SETTINGS = ["vise les conversions", "maximise les conversions", "l'objectif ventes", "la campagne trafic", "la campagne conversions", "optimise pour les clics"];
const FULL: Array<[string, "mo" | "wide"]> = [["les ventes de Naturalia cette semaine", "mo"], ["montre les créas de Naturalia", "mo"], ["quel est le ROAS de Cours Legendre ce mois", "mo"], ["compare avec la semaine dernière", "mo"], ["combien on a dépensé hier", "mo"], ["mets les chiffres de Naturalia", "mo"], ["cherche la stratégie de LPEV dans HQ", "mo"], ["génère trois visuels pour Naturalia", "mo"],
  ["les conversions de la campagne trafic", "wide"], ["et les ventes de La Fourche ?", "mo"], ["le budget Google Ads de TSE", "wide"], ["la fréquence des campagnes en direct", "wide"], ["mets ça dans un Google Sheet", "wide"], ["cherche le brief dans le Drive", "wide"]];

describe("une réponse reste dans la conversation qui a posé la question", () => {
  it.each(ANSWERS)("« %s »", (said) => {
    for (const belt of ["browser", "mo", "wide"] as const) for (const shared of [true, false]) expect([belt, shared, go(said, after(belt), shared)]).toEqual([belt, shared, belt]);
  });
  it.each(FULL)("demande complète « %s » : sa ceinture, quel que soit le tour d'avant", (said, name) => {
    for (const belt of ["browser", "mo", "wide"] as const) for (const waiting of [true, false]) expect([belt, waiting, go(said, after(belt, waiting))]).toEqual([belt, waiting, name]);
  });
  it("une puce de la question, même formulée comme une demande", () => {
    expect(go("Montre les créas de Naturalia", after("browser", true, ["Montre les créas de Naturalia", "Rien"]))).toBe("browser");
  });
  it("réglages : dans l'onglet partagé quand rien n'attend ailleurs", () => {
    for (const said of SETTINGS) { for (const p of [null, after("browser"), after("browser", false), after("mo", false), after("wide", false)]) expect([said, p, go(said, p)]).toEqual([said, p, "browser"]); expect(go(said, null, false), said).not.toBe("browser"); }
    for (const said of ["vise les conversions", "maximise les conversions"]) expect(go(said, after("mo"))).toBe("browser");
  });
  it("un ordre pour l'onglet, la main rendue ou le navigateur nommé passent avant la question d'un autre tour", () => {
    for (const said of ["change le texte principal", "descends un peu", "je te rends la main", "Mo, continue", "qu'est-ce que tu vois dans l'onglet ?", "ouvre le navigateur"]) expect(go(said, after("mo")), said).toBe("browser");
    expect(go("c'est bon", after("mo", false))).toBe("browser");
    for (const said of ["et pour La Fourche ?", "Confirme la publication", "Annule", "oui"]) expect(go(said, after("mo", false)), said).toBe("mo");
  });
  it("en pleine édition d'une annonce, « la créa » est celle de l'onglet", () => {
    for (const said of ["change la créa", "ajoute une création publicitaire"]) expect(go(said, after("browser", false)), said).toBe("browser");
    expect(go("change la créa", null)).toBe("mo");
  });
  it("navigateur fermé par l'interrupteur : jamais cette ceinture", () => {
    delete process.env.MO_BROWSER;
    expect(go("Ventes", after("browser"))).toBe("mo");
  });
});

const NOW = Date.parse("2026-12-15T10:00:00Z"); const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const user = (content: string, min: number, belt?: MoBelt): MoMessage => ({ role: "user", content, at: at(min), ...(belt ? { belt } : {}) });
const mo = (content: string, min: number): MoMessage => ({ role: "assistant", content, at: at(min) });
const card = (o: object) => `\`\`\`mo\n${JSON.stringify(o)}\n\`\`\``;

describe("le tour d'avant", () => {
  it("ceinture, question en attente et puces", () => {
    expect(previousTurn([], NOW)).toBeNull();
    expect(previousTurn([user("crée", -3, "browser"), mo(card({ say: "Presque.", ask: { question: "Quel objectif ?", options: ["Ventes", "Trafic"] } }), -2)], NOW)).toEqual({ belt: "browser", waiting: true, options: ["Ventes", "Trafic"] });
    for (const [text, waiting] of [["Quel objectif veux-tu ?", true], [card({ say: "Tout est prêt, clique toi-même sur Publier." }), true], [card({ say: "La pub est prête. Dis « Confirme la publication »." }), true], [card({ say: "Voilà les ventes." }), false], ["C'est rempli. https://ads.google.com/aw?ocid=9", false]] as const) expect([text, previousTurn([user("x", -3, "browser"), mo(text, -2)], NOW)?.waiting]).toEqual([text, waiting]);
  });
  it("réponse sans modèle : outils de Mo ; au-delà de 30 min, plus rien n'attend", () => {
    expect(previousTurn([user("x", -9, "browser"), mo("Quoi ?", -8), user("créas de Naturalia", -3), mo("Voilà.", -2)], NOW)?.belt).toBe("mo");
    expect(previousTurn([user("x", -40, "browser"), mo("Quel objectif ?", -35)], NOW)).toBeNull();
  });
});

describe("ce qu'une conversation n'a pas vu", () => {
  it("seulement depuis sa dernière réponse, sans les cartes, avec les choix", () => {
    const thread = [user("crée la campagne", -20, "browser"), mo("Quel objectif ?", -19), user("les ventes de Naturalia", -10, "mo"), mo(card({ say: "12 ventes.", cards: [{ type: "note", title: "SECRET-CARTE", markdown: "x" }], ask: { question: "Et La Fourche ?", options: ["Oui", "Non"] } }), -9)];
    const missed = missedTurns(thread, "browser");
    expect(missed).toContain("La personne : les ventes de Naturalia"); expect(missed).toContain("12 ventes."); expect(missed).toContain("Oui / Non");
    expect(missed).not.toMatch(/SECRET-CARTE|Quel objectif/);
    expect(missedTurns(thread, "mo")).toBe("");
    expect(missedTurns(thread, "wide")).toBe(""); // never answered here: no session, the relay replays the history
  });
  it("un tour jamais répondu compte comme non vu", () => {
    expect(missedTurns([user("a", -9, "mo"), mo("b", -8), user("perdue", -5, "mo")], "mo")).toContain("perdue");
  });
});

describe("route : la conversation suit la personne d'un bout à l'autre", () => {
  const say = async (message: string, tab = true) => {
    const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ message, tab }) }) as never, { params: Promise.resolve({ id: "board0000001" }) });
    expect(res?.status).toBe(202);
    const body = db.sent.at(-1)!.relayBody; return { key: body.sessionKey ?? "", text: body.messages.at(-1)!.content };
  };
  const answer = (text: string) => appendMoAnswer("board0000001", text, new Date().toISOString());
  it("question dans l'onglet, détour par les chiffres, retour dans l'onglet", async () => {
    expect((await say("crée une campagne pour Naturalia")).key).toMatch(/:browser$/); await answer("Quel objectif ?");
    const reply = await say("plutôt conversions"); expect(reply.key).toMatch(/:browser$/); expect(reply.text).not.toContain("Échangé sur ce tableau"); await answer("C'est choisi.");
    expect((await say("les ventes de Naturalia cette semaine")).key).not.toMatch(/:(browser|wide)$/); await answer("12 ventes. Et une autre marque ?");
    expect((await say("La Fourche")).key).not.toMatch(/:(browser|wide)$/); await answer("8 ventes.");
    const back = await say("mets le budget à 50 €"); expect(back.key).toMatch(/:browser$/);
    expect(back.text).toMatch(/^mets le budget à 50 €/); expect(back.text).toContain("8 ventes."); expect(back.text).not.toContain("Quel objectif ?");
    // Kept as said: what is added for the model never enters the thread (an agreement is read there).
    expect(JSON.parse(db.row.messagesJson).at(-1)).toMatchObject({ role: "user", content: "mets le budget à 50 €", belt: "browser" });
  });
});
