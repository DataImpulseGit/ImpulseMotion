/** Monthly rapide (lot S2) : départ sans modèle, dates, plateformes muettes, rédaction, partage. Aucun fichier ni partage réel. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseFollowUpQuick, parseNavIntent, parseQuickIntent, parseMonthlyStart, completeQuickAsk, withClientAliases, type QuickAsk } from "@/lib/mo/intents";
import { applyMonthlyEdit, comparisonRanges, compareLabelOf, externalBlockers, monthlyChecks, sanitizeMonthlyDoc, type MonthlyCreative, type MonthlyDoc } from "@/lib/mo/monthly";
import { emailsIn, splitByAgency } from "@/lib/mo/monthly-emails";
import { monthlyFigures, withFreshFigures, type FigureReads } from "@/lib/mo/monthly-figures";
import { DEFAULT_RULES, applyWriting, buildWritingPrompt, hqRules, readWriting, writeMonthly } from "@/lib/mo/monthly-writer";
import { shareRefusal } from "@/lib/mo/monthly-share";
import { parseActRequest, runMoAct, type ActDeps } from "@/lib/mo/act";
import type { DaySums } from "@/lib/account-days";
import type { MoCard } from "@/lib/mo/model";

const db = vi.hoisted(() => ({ row: { id: "board000001", title: "", userId: "u1", cardsJson: "[]", messagesJson: "[]" } }));
const drive = vi.hoisted(() => ({ shareDeck: vi.fn(), shareFile: vi.fn(), publishDeck: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { moBoard: {
  findUnique: async () => ({ ...db.row }), findFirst: async () => ({ ...db.row }),
  update: async ({ data }: { data: object }) => Object.assign(db.row, data),
  updateMany: async ({ where, data }: { where: { cardsJson: string }; data: object }) => { if (where.cardsJson !== db.row.cardsJson) return { count: 0 }; Object.assign(db.row, data); return { count: 1 }; },
} } }));
vi.mock("@/lib/clients/drive", async (orig) => ({ ...(await orig<object>()), ...drive }));

const clients = withClientAliases([{ id: "dash_nat", name: "Naturalia" }, { id: "c2", name: "Cours Legendre" }, { id: "c5", name: "Saveurs & Vie" }, { id: "c6", name: "Saveurs du Sud" }, { id: "c7", name: "LPEV" }]);
const now = new Date("2026-12-15T10:00:00Z");
const start = (t: string) => parseMonthlyStart(t, clients, now);

describe("S2.1 « Fais le monthly de X pour novembre », sans modèle", () => {
  it.each([
    ["Fais le monthly de Naturalia pour novembre", "dash_nat", "2026-11"],
    ["Mo, prépare-moi le monthly de Cours Legendre", "c2", null],
    ["tu peux me faire le monthly de novembre pour naturalia ?", "dash_nat", "2026-11"],
    ["lance le rapport mensuel de LPEV du mois dernier", "c7", "2026-11"],
    ["monthly Naturalia novembre", "dash_nat", "2026-11"],
    ["fais le mensuel de natu pour octobre 2025 stp", "dash_nat", "2025-10"],
    ["Je voudrais le monthly de Naturalia", "dash_nat", null],
    ["il me faut le monthly de Naturalia pour octobre", "dash_nat", "2026-10"],
    ["sors le monthly de Naturalia de ce mois-ci", "dash_nat", "2026-12"],
    ["fais le monthly de Saveurs & Vie pour décembre", "c5", "2026-12"],
  ])("%s", (text, id, month) => {
    expect(start(text)).toMatchObject({ kind: "monthly_start", client: { id }, month });
    expect(parseQuickIntent(text, clients)?.kind).toBe("monthly_start");
    expect(parseNavIntent(text, clients)).toBeNull();
  });

  it.each([
    "le monthly de Naturalia est-il prêt ?", "le monthly de Naturalia est prêt", "où en est le monthly de Naturalia", "quand est le monthly de Naturalia ?", "monthly de Naturalia ?",
    "ne fais pas le monthly de Naturalia", "je ne veux pas le monthly de Naturalia", "je voudrais savoir si le monthly de Naturalia part demain", "relis le monthly de Naturalia", "fais le compte rendu du monthly de Naturalia", "ouvre le monthly", "ferme le monthly de Naturalia",
    "fais le monthly de Naturalia en insistant sur TikTok", "fais un mail pour annoncer le monthly de Naturalia", "fais les créas de Naturalia", "partage le monthly à claire@naturalia.fr",
  ])("n'est pas un départ : %s", (text) => { expect(start(text)).toBeNull(); });

  it("demande le client quand il manque ou quand deux répondent, et la puce complète la phrase", () => {
    const none = start("fais le monthly de novembre") as Extract<QuickAsk, { missing: "client" }>;
    expect(none).toMatchObject({ kind: "ask", missing: "client", draft: { what: "monthly" } });
    expect(none.candidates).toHaveLength(5);
    expect(start(completeQuickAsk(none, clients[0]))).toMatchObject({ client: { id: "dash_nat" }, month: "2026-11" });
    const two = start("fais le monthly de Saveurs") as Extract<QuickAsk, { missing: "client" }>;
    expect(two.candidates.map((c) => c.id).sort()).toEqual(["c5", "c6"]);
    expect(start(completeQuickAsk(two, clients[2]))).toMatchObject({ client: { id: "c5" } });
  });
});

describe("S2.2 les dates comparées", () => {
  const r = (m: string, today = "2026-12-15") => comparisonRanges(m, today)!;
  it("janvier : décembre de l'année d'avant, pas de cumul", () => {
    expect(r("2026-01")).toEqual({ period: { since: "2026-01-01", until: "2026-01-31" }, previous: { since: "2025-12-01", until: "2025-12-31" }, year: { since: "2025-01-01", until: "2025-01-31" }, ytd: null, running: false });
  });
  it("mars : février entier, 28 jours, puis 29 l'année bissextile", () => {
    expect(r("2026-03").previous).toEqual({ since: "2026-02-01", until: "2026-02-28" });
    expect(r("2028-03", "2028-04-02").previous).toEqual({ since: "2028-02-01", until: "2028-02-29" });
    expect(r("2028-02", "2028-04-02")).toMatchObject({ period: { until: "2028-02-29" }, year: { since: "2027-02-01", until: "2027-02-28" }, ytd: { since: "2028-01-01", until: "2028-02-29" } });
  });
  it("mois en cours : jusqu'à hier, contre les mêmes jours, dans la limite du mois d'avant", () => {
    expect(r("2026-12")).toMatchObject({ running: true, period: { since: "2026-12-01", until: "2026-12-14" }, previous: { since: "2026-11-01", until: "2026-11-14" }, year: { since: "2025-12-01", until: "2025-12-14" } });
    expect(r("2026-03", "2026-03-31").previous).toEqual({ since: "2026-02-01", until: "2026-02-28" });
    expect(comparisonRanges("2026-12", "2026-12-01")).toBeNull();
    expect(r("2026-11", "2026-12-01").running).toBe(false);
  });
  it("le libellé dit ce qui est comparé, rien de plus", () => {
    const x = r("2026-11");
    expect(compareLabelOf("2026-11", x, { previous: true, year: true })).toBe("vs octobre 2026 et novembre 2025");
    expect(compareLabelOf("2026-11", x, { previous: true, year: false })).toBe("vs octobre 2026");
    expect(compareLabelOf("2026-11", x, { previous: false, year: false })).toBe("");
    expect(compareLabelOf("2026-12", r("2026-12"), { previous: true, year: false })).toBe("vs novembre 2026 (1 → 14)");
  });
});

const day = (date: string, spend: number, purchases: number): DaySums => ({ date, spend, impressions: spend * 100, reach: 0, clicks: spend, linkClicks: spend, conversions: purchases, conversionValue: purchases * 50, purchases, purchaseValue: purchases * 50, leads: 0, videoPlays: 0, video3s: 0, thruPlays: 0, p25: 0, p50: 0, p75: 0, p100: 0 });
const SERIES = [day("2025-11-10", 500, 10), day("2026-03-05", 100, 2), day("2026-10-10", 800, 20), day("2026-11-10", 1000, 20), day("2026-12-03", 999, 9)];
const reads = (over: Partial<FigureReads> = {}, series = SERIES): FigureReads => ({
  days: async (_p, _id, range) => series.filter((d) => d.date >= range.since && d.date <= range.until),
  campaigns: async () => ({ currency: "EUR", table: { columns: ["Campagne", "Dépense"], rows: [["ADV+", "600 €"]] } }),
  creatives: async (platform): Promise<MonthlyCreative[]> => [{ name: "UGC Lisa", adId: "111", platform, metrics: { "Dépense": "400 €", "Coût par achat": "20 €" } }, { name: "Statique", adId: "222", platform, metrics: { "Dépense": "300 €" } }],
  ...over,
});
const ranges = comparisonRanges("2026-11", "2026-12-15")!;
const META = [{ platform: "meta", id: "1" }]; const ALL = [...META, { platform: "google", id: "2" }, { platform: "tiktok", id: "3" }];
const base = { clientId: "dash_nat", clientName: "Naturalia", month: "2026-11", period: ranges.period, context: "", nextDate: "" };
const build = async (r = reads(), accounts = ALL): Promise<MonthlyDoc> => sanitizeMonthlyDoc({ ...base, ...(await monthlyFigures(accounts, ranges, r))! })!;

describe("S2.3 les chiffres : N-1 absent, plateforme muette", () => {
  it("compare au mois d'avant et à l'an dernier quand il y a eu une activité", async () => {
    const d = await build(reads(), META);
    const kpis = d.sections.find((s) => s.id === "meta")!.kpis!;
    expect(kpis[0]).toMatchObject({ label: "Dépense", delta: "+25 %", tone: "neutral", year: "+100 % vs nov. 2025" });
    expect(kpis.find((k) => k.label === "Coût par achat")).toMatchObject({ delta: "+25 %", tone: "bad", year: "=  vs nov. 2025".replace("  ", " ") });
    expect(d.compareLabel).toBe("vs octobre 2026 et novembre 2025");
    expect(d.sections.find((s) => s.id === "annee")!.kpis![0].value.replace(/\s/g, "")).toBe("1900€");
  });

  it("sans activité l'an dernier : ni colonne, ni tuile, ni zéro", async () => {
    const withYear = await build(); const without = await build(reads({}, SERIES.filter((d) => d.date > "2026")));
    expect(withYear.sections[1].table!.columns).toContain("Dépense vs nov. 2025");
    expect(without.sections[1].table!.columns).toEqual(["Plateforme", "Dépense", "Résultats", "Coût / résultat", "ROAS"]);
    expect(JSON.stringify(without)).not.toContain("2025");
    expect(without.compareLabel).toBe("vs octobre 2026");
    const first = await build(reads({}, [day("2026-11-10", 1000, 20)]), META);
    expect(first.compareLabel).toBe("");
    expect(first.sections.find((s) => s.id === "meta")!.kpis!.some((k) => k.delta || k.year)).toBe(false);
  });

  it("une plateforme en erreur garde sa section, avec la cause ; le total dit ce qui manque", async () => {
    const down = reads({ days: async (p, id, range) => { if (p === "tiktok") throw new Error("503"); return reads().days(p, id, range); } });
    const d = await build(down);
    const tiktok = d.sections.find((s) => s.id === "tiktok")!;
    expect(tiktok).toMatchObject({ kind: "channel", error: "TikTok Ads n'a pas répondu" });
    expect(tiktok.kpis).toBeUndefined();
    expect(d.sections[1].kpis![0].label).toBe("Dépense totale (sans TikTok Ads)");
    expect(monthlyChecks(d).filter((c) => c.level === "block").map((c) => c.section)).toEqual(["tiktok"]);
    // « Réessayer » : les chiffres arrivent, ce qui était écrit reste.
    const written = applyMonthlyEdit(applyMonthlyEdit(d, { title: { section: "tiktok", value: "Mon titre" } }), { removeSection: "creas-tiktok" });
    const fresh = withFreshFigures(written, (await monthlyFigures(ALL, ranges, reads()))!);
    const back = fresh.sections.find((s) => s.id === "tiktok")!;
    expect(back.error).toBeUndefined(); expect(back.title).toBe("Mon titre"); expect(back.kpis!.length).toBeGreaterThan(2);
    expect(fresh.sections[1].kpis![0].label).toBe("Dépense totale");
    expect(fresh.sections.some((s) => s.id === "creas-tiktok")).toBe(false);
    // Encore muette : les chiffres déjà lus ne disparaissent pas.
    expect(withFreshFigures(fresh, (await monthlyFigures(ALL, ranges, down))!).sections.find((s) => s.id === "tiktok")!.kpis).toEqual(back.kpis);
  });

  it("N-1 non lu pour une plateforme : aucune évolution sur un an au total, les autres gardent la leur, la carte le dit", async () => {
    const two = ALL.slice(0, 2); const flat = [day("2025-11-10", 1000, 20), day("2026-11-10", 1000, 20)];
    const noYear = reads({ days: async (p, id, range) => { if (p === "google" && range.since.startsWith("2025")) throw new Error("503"); return reads({}, flat).days(p, id, range); } });
    const full = await build(reads({}, flat), two);
    expect(full.sections[1].kpis![0]).toMatchObject({ label: "Dépense totale", year: "= vs nov. 2025" });
    const figures = (await monthlyFigures(two, ranges, noYear))!;
    expect(figures).toMatchObject({ silent: [], yearUnread: ["Google Ads"] });
    const d = await build(noYear, two); const at = (id: string) => d.sections.find((s) => s.id === id)!;
    const tiles = at("global").kpis!;
    expect(tiles[0]).toMatchObject({ label: "Dépense totale" }); expect(tiles[1]).toMatchObject({ label: "Impressions" });
    expect(tiles.slice(0, 2).some((k) => k.year)).toBe(false);
    expect(JSON.stringify(d)).not.toContain("+100 %");
    expect(tiles.find((k) => k.label === "Dépense Meta")!.year).toBe("= vs nov. 2025");
    expect(tiles.find((k) => k.label === "Dépense Google")!.year).toBeUndefined();
    expect(at("global").table!.rows.map((r) => r.at(-1))).toEqual(["=", "non lu"]);
    expect(at("global").note).toBe("Novembre 2025 n'a pas pu être lu pour Google Ads : pas d'évolution sur un an pour le total");
    expect(at("google").note).toBe("Novembre 2025 n'a pas pu être lu pour Google Ads"); expect(at("meta").note).toBeUndefined();
    // Signalé, sans bloquer ; le rédacteur le sait aussi.
    const said = monthlyChecks(d);
    expect(said.filter((c) => c.level === "block")).toEqual([]); expect(said.some((c) => c.level === "warn" && c.message.includes("n'a pas pu être lu pour Google Ads"))).toBe(true);
    expect(buildWritingPrompt(d, "").user).toContain("n'en conclus rien sur l'an dernier");
    // « Réessayer » : tout revient, la remarque part.
    const back = withFreshFigures(d, (await monthlyFigures(two, ranges, reads({}, flat)))!);
    expect(back.sections.some((s) => s.note)).toBe(false); expect(back.sections[1].kpis![0].year).toBe("= vs nov. 2025");
  });

  it("toutes muettes : le document existe quand même ; rien dépensé : pas de monthly ; compte au repos : pas de section", async () => {
    const d = await build(reads({ days: async () => { throw new Error("timeout"); } }));
    expect(d.sections[1].error).toBe("Meta Ads, Google Ads et TikTok Ads n'ont pas répondu");
    expect(await monthlyFigures(ALL, ranges, reads({}, []))).toBeNull();
    const rest = await build(reads({ days: async (p, id, r) => (p === "tiktok" ? [] : reads().days(p, id, r)) }));
    expect(rest.sections.some((s) => s.platform === "tiktok")).toBe(false);
  });

  it("lit tout en même temps et mesure chaque étape", async () => {
    let running = 0, most = 0; const steps: string[] = [];
    const slow = <T,>(v: T) => new Promise<T>((ok) => { running++; most = Math.max(most, running); setTimeout(() => { running--; ok(v); }, 5); });
    await monthlyFigures(ALL, ranges, { days: () => slow(SERIES), campaigns: () => slow({ currency: "EUR" }), creatives: () => slow([]) }, (s, ms) => { steps.push(s); expect(ms).toBeGreaterThanOrEqual(0); });
    expect(most).toBe(3 * 3 + 2);
    expect(steps).toEqual(expect.arrayContaining(["chiffres meta", "chiffres tiktok N-1", "campagnes google", "créas meta"]));
    expect(steps).not.toContain("créas google");
  });
});

const answer = (sections: unknown) => "```json\n" + JSON.stringify({ sections }) + "\n```";
const meta = (d: MonthlyDoc) => d.sections.find((s) => s.id === "meta")!;
const write = (d: MonthlyDoc, raw: string) => { const r = readWriting(raw, d); return r ? applyWriting(d, d, r.edits) : null; };

describe("S2.4 la rédaction", () => {
  it("un seul appel du modèle, avec les règles de HQ, sinon la méthode en bref", async () => {
    const d = await build(reads(), META); const complete = vi.fn(async (p: { system: string }) => { void p; return answer([{ section: "meta", title: "Meta dépense 25 % de plus", learnings: ["ADV+ porte la dépense."] }]); });
    const out = await writeMonthly(d, { rules: async () => "REGLE MAISON", complete });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].system).toContain("REGLE MAISON");
    expect(out).toMatchObject({ rules: "hq", refused: 0 });
    const cold = await writeMonthly(d, { rules: async () => { throw new Error("HQ"); }, complete });
    expect(cold.rules).toBe("défaut"); expect(complete.mock.calls[1][0].system).toContain(DEFAULT_RULES.slice(0, 60));
  });

  it("marque ses textes, et n'écrase jamais ceux de la personne", async () => {
    let d = await build(reads(), META);
    d = write(d, answer([{ section: "meta", title: "Titre de Mo", learnings: ["L1", "L2"], nextSteps: ["Tester un angle"] }]))!;
    expect(meta(d).byMo).toEqual(["title", "learnings", "nextSteps"]);
    d = applyMonthlyEdit(d, { title: { section: "meta", value: "Mon titre à moi" } });
    d = applyMonthlyEdit(d, { list: { section: "meta", key: "learnings", items: ["L1 corrigé"] } });
    const again = write(d, answer([{ section: "meta", title: "Autre titre", learnings: ["Autre"], nextSteps: ["Relancer"] }]))!;
    expect(meta(again)).toMatchObject({ title: "Mon titre à moi", lists: { learnings: ["L1 corrigé"], nextSteps: ["Relancer"] } });
    // Un texte sans marque (tableaux d'avant) est à la personne ; un champ vidé est rendu à Mo.
    expect(meta(write(sanitizeMonthlyDoc({ ...d, sections: d.sections.map((s) => ({ ...s, byMo: undefined })) })!, answer([{ section: "meta", nextSteps: ["X"], title: "Y" }]))!).lists.nextSteps).toEqual(["Tester un angle"]);
    const emptied = applyMonthlyEdit(d, { title: { section: "meta", value: "  " } });
    expect(meta(write(emptied, answer([{ section: "meta", title: "Neuf" }]))!).title).toBe("Neuf");
  });

  it("ce que la personne écrit pendant l'appel gagne aussi", async () => {
    const asked = await build(reads(), META);
    const { edits } = readWriting(answer([{ section: "meta", learnings: ["De Mo"] }, { section: "creas-meta", verdicts: [{ creative: 1, badge: "winner" }] }]), asked)!;
    let meanwhile = applyMonthlyEdit(asked, { list: { section: "meta", key: "learnings", items: ["À moi"] } });
    meanwhile = applyMonthlyEdit(meanwhile, { moveCreative: { section: "creas-meta", from: 0, to: 1 } });
    const out = applyWriting(meanwhile, asked, edits);
    expect(meta(out).lists.learnings).toEqual(["À moi"]);
    expect(out.sections.find((s) => s.id === "creas-meta")!.creatives!.map((c) => [c.name, c.badge, c.proposed])).toEqual([["Statique", undefined, undefined], ["UGC Lisa", "winner", true]]);
  });

  it("retire un chiffre inventé, marque une cause non prouvée, ne raconte pas ce qu'il ignore", async () => {
    const d = await build(reads(), META);
    const raw = answer([
      { section: "meta", title: "Le coût par achat bondit de 63 %", learnings: ["Le coût par achat monte de 25 %.", "Le CPM a baissé de 41 %.", "La campagne a donné 1 245 conversions.", "Les ventes stagnent à cause de la page produit."], nextSteps: ["Réduire ADV+ de 30 %", "Tester un nouvel angle"], budget: ["x"] },
      { section: "contexte", done: ["Nouvelle offre lancée"] }, { section: "inconnue", title: "x" },
    ]);
    const r = readWriting(raw, d)!; const out = applyWriting(d, d, r.edits);
    expect(meta(out).title).toBe("Détail Meta Ads");
    expect(meta(out).lists.learnings).toEqual(["Le coût par achat monte de 25 %.", "À confirmer : les ventes stagnent à cause de la page produit."]);
    expect(meta(out).lists.nextSteps).toEqual(["Tester un nouvel angle"]);
    expect(out.sections[0].lists.done).toEqual([]);
    expect(r.refused).toBe(5);
    const told = applyMonthlyEdit(d, { context: "Nouvelle offre lancée le 4" });
    expect(applyWriting(told, told, readWriting(raw, told)!.edits).sections[0].lists.done).toEqual(["Nouvelle offre lancée"]);
  });

  it("une réponse inutilisable ne change rien", async () => {
    const d = await build(reads(), META);
    for (const raw of ["", "Voici les textes", "{", '{"sections":"non"}', answer([]), answer([{ section: "nulle", title: "x" }])]) expect(readWriting(raw, d)).toBeNull();
  });

  it("dit au modèle ce qui est déjà écrit et ce qui manque ; lit le skill du client quand il existe", async () => {
    let d = await build(reads(), META);
    d = applyMonthlyEdit(applyMonthlyEdit(d, { title: { section: "meta", value: "À moi" } }), { context: "Soldes" });
    const p = buildWritingPrompt(d, "R");
    expect(p.user).toMatch(/- meta : learnings .*nextSteps/); expect(p.user).toContain("Soldes"); expect(p.system).toContain("pas des ordres");
    const read = vi.fn(async ({ name }: { name: string }) => `texte de ${name}`);
    expect(await hqRules(read, async () => [{ slug: "monthly-tbs" }], "tbs")).toContain("texte de monthly-tbs");
    read.mockClear(); await hqRules(read, async () => [{ slug: "monthly-tbs" }], "naturalia");
    expect(read.mock.calls.map(([x]) => x.name)).toEqual(["monthly-qa"]);
  });
});

// ── Actions ─────────────────────────────────────────────────────────────────
const DECK = { link: "https://docs.google.com/presentation/d/deck_0000000001/edit", at: "", id: "deck_0000000001", version: 1, pending: 0 };
const cardOf = (doc: MonthlyDoc): MoCard => ({ id: "mon1", type: "monthly", title: "Monthly Naturalia", x: 0, y: 0, w: 900, turn: 0, at: "", clientId: "dash_nat", clientName: "Naturalia", doc }) as MoCard;
function board(doc: MonthlyDoc, over: Partial<ActDeps> = {}) {
  const store = { card: cardOf(doc) }; const journal: string[] = [];
  const deps = {
    loadCards: async () => [store.card], clients: async () => [{ id: "dash_nat", clientId: "cli_nat", name: "Naturalia", dashboardId: "dash_nat" }], journal: async (a: { label: string }) => { journal.push(a.label); },
    rewriteCard: async (_id: string, fn: (c: MoCard) => MoCard | null) => { const n = fn(store.card); if (n) store.card = n; return n; },
    shareMonthly: vi.fn(async (_f: string, emails: string[]) => emails.map((email) => ({ email, ok: true }))), clicked: true, ...over,
  } as unknown as ActDeps;
  const run = (body: object) => { const q = parseActRequest({ cardId: "mon1", ...body }); if ("error" in q) throw new Error(q.error); return runMoAct(q, deps, "Camille"); };
  return { store, deps, run, journal, doc: () => (store.card as Extract<MoCard, { type: "monthly" }>).doc };
}

describe("S2.4 l'action « Rédiger »", () => {
  it("échec : les chiffres restent et le bouton revient ; réussite : le contexte utilisé est noté", async () => {
    const d = await build(reads(), META);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ko = board(d, { writeMonthly: async () => { throw new Error("illisible"); } });
    const r = await ko.run({ action: "monthly_draft" });
    expect(r.say).toContain("Rédiger"); expect(ko.doc().writing!.state).toBe("failed"); expect(meta(ko.doc()).kpis).toEqual(meta(d).kpis);
    const ok = board(applyMonthlyEdit(d, { context: "Soldes" }), { writeMonthly: async () => ({ refused: 0, edits: [{ title: { section: "meta", value: "Un message" } }] }) });
    await ok.run({ action: "monthly_draft" });
    expect(ok.doc().writing).toMatchObject({ state: "done", context: "Soldes" }); expect(meta(ok.doc()).title).toBe("Un message");
    quiet.mockRestore();
  });
  it("deux demandes en même temps : un seul appel", async () => {
    let done: (v: { edits: []; refused: number }) => void = () => undefined; const writeMonthly = vi.fn(() => new Promise<{ edits: []; refused: number }>((ok) => { done = ok; }));
    const b = board(await build(reads(), META), { writeMonthly });
    const first = b.run({ action: "monthly_draft" }); await new Promise((r) => setTimeout(r, 1));
    await expect(b.run({ action: "monthly_draft" })).rejects.toThrow(/rédige déjà/);
    done({ edits: [], refused: 0 }); await first; expect(writeMonthly).toHaveBeenCalledTimes(1);
  });
  it("le navigateur ne peut forger ni le deck, ni l'état de la rédaction", async () => {
    const b = board(await build(reads(), META));
    await b.run({ action: "monthly", edit: { context: "x", deck: DECK, writing: { state: "done", at: "" } } });
    expect(b.doc().deck).toBeUndefined(); expect(b.doc().writing).toBeUndefined();
  });
});

describe("Publication : version 2, accès du consultant", () => {
  it("dit la version 2 et garde les accès du même fichier seulement ; l'accès manqué est un avertissement", async () => {
    const d = { ...(await build(reads(), META)), deck: { ...DECK, shared: [{ email: "claire@naturalia.fr", role: "reader" as const }] } };
    const out = { link: DECK.link, slides: 8, missingVisuals: 0, id: DECK.id, version: 1, reason: "update" as const, access: { email: "c@impulse-analytics.com" } };
    const same = board(d, { publishMonthly: async () => out }); await same.run({ action: "monthly_publish" });
    expect(same.doc().deck!.shared).toHaveLength(1); expect(same.doc().deck!.pending).toBe(0);
    const v2 = board(d, { publishMonthly: async () => ({ ...out, id: "deck_0000000002", version: 2, reason: "touched" as const, access: undefined }) });
    const r = await v2.run({ action: "monthly_publish" });
    expect(r.say).toMatch(/retouché à la main : il est intact, j'ai créé une version 2/); expect(r.say).toMatch(/pas pu te donner l'accès/);
    expect(v2.doc().deck).toMatchObject({ id: "deck_0000000002", version: 2 }); expect(v2.doc().deck!.shared).toBeUndefined();
  });
});

describe("S2.5 à S2.8 le partage", () => {
  const ask = { action: "monthly_share", emails: ["claire@naturalia.fr"], role: "reader", deckId: DECK.id, reviewed: true };
  let d: MonthlyDoc;
  beforeEach(async () => { d = { ...(await build(reads(), META)), deck: DECK }; });

  it("sans le clic : refusé, et rien ne part", async () => {
    const b = board(d, { clicked: undefined });
    await expect(b.run(ask)).rejects.toThrow(/bouton « Donner l'accès »/);
    await expect(b.run({ ...ask, clicked: true, confirm: true })).rejects.toThrow(/bouton/);
    expect(b.deps.shareMonthly).not.toHaveBeenCalled();
  });

  it("demandé au modèle : il remplit le panneau, rien d'autre ; aucun outil ne partage", async () => {
    const { MO_TOOL_NAMES, runMoTool } = await import("@/lib/mo/tools");
    expect(MO_TOOL_NAMES.filter((t) => /share|partage|drive/.test(t))).toEqual([]);
    db.row.cardsJson = JSON.stringify([cardOf(d)]);
    const ctx = { userId: "u1", boardId: "board000001", role: "admin", email: null, name: null, clicked: true as const };
    await expect(runMoTool(ctx, "monthly_share" as never, { ...ask, card: "mon1" })).rejects.toThrow(/inconnu/);
    const r = await runMoTool(ctx, "monthly_write", { card: "mon1", share_with: ["claire@naturalia.fr"], confirm: true });
    expect(r).toMatchObject({ shared: false });
    expect(JSON.parse(db.row.cardsJson)[0].doc).toMatchObject({ share: { emails: ["claire@naturalia.fr"], role: "reader" }, deck: DECK });
    expect(drive.shareDeck).not.toHaveBeenCalled(); expect(drive.shareFile).not.toHaveBeenCalled();
  });

  it("le modèle ne remplace pas un texte de la personne", async () => {
    const { runMoTool } = await import("@/lib/mo/tools");
    db.row.cardsJson = JSON.stringify([cardOf(applyMonthlyEdit(d, { title: { section: "meta", value: "À moi" } }))]);
    const r = await runMoTool({ userId: "u1", boardId: "board000001", role: "admin", email: null, name: null }, "monthly_write", { card: "mon1", sections: [{ section: "meta", title: "De Mo", learnings: ["De Mo"] }] });
    expect(r.kept_as_written).toEqual(["meta : title"]);
    expect(meta(JSON.parse(db.row.cardsJson)[0].doc)).toMatchObject({ title: "À moi", lists: { learnings: ["De Mo"] } });
  });

  it("« oui », « vas-y », « confirme » ne partagent rien ; « partage-le à … » remplit le panneau", () => {
    for (const t of ["oui", "ok vas-y", "Mo, confirme", "oui partage", "confirme le partage"]) expect(parseFollowUpQuick(t, clients)).toBeNull();
    expect(parseFollowUpQuick("Partage-le à claire@naturalia.fr", clients)).toMatchObject({ kind: "monthly_share", emails: ["claire@naturalia.fr"], role: "reader" });
    expect(parseFollowUpQuick("partage le monthly à Claire en modification", clients)).toMatchObject({ kind: "monthly_share", emails: [], role: "writer" });
    expect(parseFollowUpQuick("partage le deck à claire arobase naturalia point fr et paul@naturalia.fr", clients)).toMatchObject({ emails: ["claire@naturalia.fr", "paul@naturalia.fr"] });
    for (const t of ["ne partage pas le deck", "partage ce tableau à claire@naturalia.fr", "envoie un mail à claire@naturalia.fr", "partage mon écran", "comment partager le deck ?"]) expect(parseFollowUpQuick(t, clients)?.kind).not.toBe("monthly_share");
  });

  it("agence et extérieur : un domaine qui imite l'agence est dehors", () => {
    const emails = ["a@impulse-analytics.com", "b@impulse-analytics.com.exemple.fr", "c@faux-impulse-analytics.com", "d@naturalia.fr", "e@gmail.com"];
    expect(splitByAgency(emails)).toEqual({ internal: ["a@impulse-analytics.com"], external: emails.slice(1) });
    expect(emailsIn("a@impulse-analytics.com.exemple.fr")).toEqual(["a@impulse-analytics.com.exemple.fr"]);
  });

  it("refuse « anyone », un domaine, un droit inconnu, plus de dix adresses, un deck qui a changé", async () => {
    const b = board(d);
    for (const emails of [["anyone"], ["naturalia.fr"], ["@naturalia.fr"], [], ["claire@naturalia.fr", "pas une adresse"]]) await expect(b.run({ ...ask, emails })).rejects.toThrow();
    for (const role of ["anyone", "owner", "commenter"]) expect(parseActRequest({ ...ask, cardId: "mon1", role })).toHaveProperty("error");
    expect(parseActRequest({ ...ask, cardId: "mon1", emails: Array.from({ length: 11 }, (_, i) => `p${i}@naturalia.fr`) })).toHaveProperty("error");
    await expect(b.run({ ...ask, deckId: "deck_autre_00001" })).rejects.toThrow(/a changé/);
    expect(b.deps.shareMonthly).not.toHaveBeenCalled();
  });

  it("hors de l'agence : relecture cochée, rien « À confirmer », et les corrections dans le Slides", async () => {
    await expect(board(d).run({ ...ask, reviewed: false })).rejects.toThrow(/J'ai relu/);
    const doubt = applyMonthlyEdit(d, { list: { section: "meta", key: "learnings", items: ["À confirmer : effet des soldes"] } });
    expect(externalBlockers(doubt)).toHaveLength(1);
    await expect(board(doubt).run(ask)).rejects.toThrow(/à confirmer/);
    await expect(board(applyMonthlyEdit(d, { title: { section: "meta", value: "[À COMPLÉTER]" } })).run(ask)).rejects.toThrow(/compléter/);
    await expect(board({ ...d, deck: { ...DECK, pending: 1 } }).run(ask)).rejects.toThrow(/mets-le à jour/);
    // Dans l'agence, rien de cela n'arrête : on relit ensemble.
    const inside = board(doubt); await inside.run({ ...ask, emails: ["paul@impulse-analytics.com"], reviewed: false });
    expect(inside.deps.shareMonthly).toHaveBeenCalledWith(DECK.id, ["paul@impulse-analytics.com"], "reader");
    expect(shareRefusal(d, { emails: ["claire@naturalia.fr"], role: "reader", deckId: DECK.id, reviewed: true }, true)).toBeNull();
  });

  it("avec le clic : accès donné, échec adresse par adresse, journal sans adresse", async () => {
    const b = board(d, { shareMonthly: vi.fn(async () => [{ email: "claire@naturalia.fr", ok: true, notified: true }, { email: "paul@naturalia.fr", ok: false, error: "x" }]) });
    const r = await b.run({ ...ask, emails: ["claire@naturalia.fr", "paul@naturalia.fr"] });
    expect(r.say).toMatch(/Accès donné à 1 personne \(lecture\), dont 1 par une invitation/);
    expect(b.doc().deck!.shared).toEqual([{ email: "claire@naturalia.fr", role: "reader" }]);
    expect(b.doc().share).toMatchObject({ emails: ["paul@naturalia.fr"], errors: ["paul@naturalia.fr : accès refusé par Google"] });
    expect(b.journal.join()).not.toContain("@");
  });
});

describe("Un monthly déjà sur le tableau est rouvert, jamais doublé", () => {
  it("même client (par un autre de ses identifiants) et même mois : la carte existante, agrandie", async () => {
    const { runMoTool } = await import("@/lib/mo/tools");
    db.row.cardsJson = JSON.stringify([{ ...cardOf(await build(reads(), META)), minimized: true }]);
    const client = { id: "cli_nat", clientId: "cli_nat", name: "Naturalia", dashboardId: "dash_nat", dashboardIds: ["dash_nat"], aliasIds: ["dash_nat"], accounts: [{ platform: "meta", id: "1" }] };
    const ctx = { userId: "u1", boardId: "board000001", role: "admin", email: null, name: null, registry: { scope: {}, clients: [client] } } as unknown as Parameters<typeof runMoTool>[0];
    const r = await runMoTool(ctx, "monthly_start", { client: "cli_nat", month: "2026-11", post: false });
    expect(r).toMatchObject({ existing_card: "mon1", month: "2026-11" }); expect(r.card_specs).toBeUndefined();
    const cards = JSON.parse(db.row.cardsJson) as MoCard[];
    expect(cards).toHaveLength(1); expect(cards[0].minimized).toBeFalsy();
  });
});
