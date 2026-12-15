import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cards: "[]" }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    moBoard: {
      findUnique: async () => ({ cardsJson: state.cards, messagesJson: "[]" }),
      findFirst: async () => ({ id: "cmboard0000000000000000001", cardsJson: state.cards, messagesJson: "[]" }),
      update: async ({ data }: { data: { cardsJson: string } }) => { state.cards = data.cardsJson; return {}; },
      updateMany: async ({ where, data }: { where: { cardsJson: string }; data: { cardsJson: string } }) => { if (where.cardsJson !== state.cards) return { count: 0 }; state.cards = data.cardsJson; return { count: 1 }; },
    },
  },
}));

import { COMPOSE_URL_MAX, composeUrl, mailboxUrl, sanitizeMail } from "@/lib/mo/mail";
import { describeCards, parseMoAnswer, type MoCard } from "@/lib/mo/model";
import { runMoTool, type MoToolContext } from "@/lib/mo/tools";

const ctx: MoToolContext = { userId: "u1", boardId: "cmboard0000000000000000001", role: "consultant", email: "julie@exemple.fr", name: "Julie" };
const cards = () => JSON.parse(state.cards) as MoCard[];
beforeEach(() => { state.cards = "[]"; });

describe("adresse Gmail", () => {
  const { mail } = sanitizeMail({ to: ["Claire@Naturalia.fr"], cc: "paul@naturalia.fr; paul@naturalia.fr", subject: "Bilan & suite", body: "Bonjour Claire,\nCPA à 12 € (+3 %)\n&to=pirate@x.fr" });
  it("ouvre la boîte de la personne connectée, texte intact", () => {
    const { url, pasteBody } = composeUrl(mail, "julie+pub@exemple.fr");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://mail.google.com/mail/");
    expect(pasteBody).toBe(false);
    expect(u.searchParams.getAll("to")).toEqual(["claire@naturalia.fr"]);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ authuser: "julie+pub@exemple.fr", view: "cm", cc: "paul@naturalia.fr", su: "Bilan & suite", body: mail.body });
    expect(new URL(mailboxUrl("julie@exemple.fr")).searchParams.get("authuser")).toBe("julie@exemple.fr");
  });
  it("un texte trop long se colle à la main au lieu d'être coupé", () => {
    const r = composeUrl({ ...mail, body: "é".repeat(5000) }, "julie@exemple.fr");
    expect(r.pasteBody).toBe(true); expect(r.url.length).toBeLessThan(COMPOSE_URL_MAX); expect(r.url).not.toContain("body=");
  });
  it("rend les adresses refusées, et un objet sur une ligne", () => {
    const r = sanitizeMail({ to: ["claire", "ok@a.fr", "Claire <c@a.fr>"], subject: "Un\nBcc: x@y.fr" });
    expect(r.mail.to).toEqual(["ok@a.fr"]); expect(r.refused).toEqual(["claire", "claire <c@a.fr>"]); expect(r.mail.subject).toBe("Un Bcc: x@y.fr");
  });
});

describe("outil mail_compose", () => {
  it("pose la carte, la corrige sur place en gardant le reste, sans rien envoyer", async () => {
    const r = await runMoTool(ctx, "mail_compose", { to: ["claire@naturalia.fr"], subject: "Bilan", body: "Bonjour" });
    expect(String(r.posted)).toContain("PAS envoyé");
    await runMoTool(ctx, "mail_compose", { card: r.posted_card, body: "Bonjour Claire" });
    expect(cards()).toHaveLength(1);
    expect(cards()[0].mailDraft).toEqual({ to: ["claire@naturalia.fr"], cc: [], subject: "Bilan", body: "Bonjour Claire" });
    expect(describeCards(cards())).toMatch(/mail préparé, PAS envoyé.*claire@naturalia\.fr/);
  });
  it("sans contenu : le bouton vers la boîte ; carte inconnue : refus", async () => {
    await runMoTool(ctx, "mail_compose", {});
    expect(cards()[0].title).toBe("Ma boîte Gmail");
    await expect(runMoTool(ctx, "mail_compose", { card: "zzz999", body: "x" })).rejects.toThrow("n'est pas un mail");
  });
  it("le modèle ne pose pas lui-même une carte mail dans sa réponse", () => {
    const a = parseMoAnswer('```mo\n{"say":"ok","cards":[{"type":"note","title":"x","markdown":"y","mailDraft":{"to":["a@b.fr"],"cc":[],"subject":"s","body":"b"}}]}\n```');
    expect(a.cards[0]).not.toHaveProperty("mailDraft");
  });
});
