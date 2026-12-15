import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VAD_DEFAULT, VOICE_MODES, asksAloud, asksToRepeat, boardChange, cardsOutcome, initialSpeech, shouldSpeak, spokenText, streamedOutcome, voiceModeOf, nextSentences, sayProgress, speechReduce, splitSentences, vadInitial, vadStep, type SpeechState, type SpokenOutcome, type VadState } from "@/lib/mo/voice";

describe("Mo voice — the « say » of a streaming answer", () => {
  it("reads the field while it streams and knows when it is complete", () => {
    expect(sayProgress('```mo\n{\n  "say": "Voilà les créas. Deux ont')).toEqual({ text: "Voilà les créas. Deux ont", complete: false });
    expect(sayProgress('{"say": "Voilà les créas. Deux ont bien marché.", "cards": []')).toEqual({ text: "Voilà les créas. Deux ont bien marché.", complete: true });
    expect(sayProgress('{"cards": [')).toBeNull();
    expect(sayProgress('{"say": "L\\u2019écart est net. ')).toEqual({ text: "L’écart est net. ", complete: false });
  });
  it("splits sentences and keeps the trailing fragment", () => {
    expect(splitSentences("Voilà les créas. Deux ont bien marché ! Et la suite")).toEqual(["Voilà les créas.", "Deux ont bien marché !", "Et la suite"]);
    expect(splitSentences("Une seule phrase…")).toEqual(["Une seule phrase…"]);
  });
  it("hands out the complete sentences once, the fragment at the end", () => {
    let r = nextSentences({ text: "Voilà les créas. Deux ont", complete: false }, 0);
    expect(r).toEqual({ sentences: ["Voilà les créas."], spoken: 1 });
    r = nextSentences({ text: "Voilà les créas. Deux ont bien marché. Et", complete: false }, r.spoken);
    expect(r).toEqual({ sentences: ["Deux ont bien marché."], spoken: 2 });
    r = nextSentences({ text: "Voilà les créas. Deux ont bien marché. Et la suite.", complete: true }, r.spoken);
    expect(r).toEqual({ sentences: ["Et la suite."], spoken: 3 });
    expect(nextSentences({ text: "Voilà les créas. Deux ont bien marché. Et la suite.", complete: true }, 3).sentences).toEqual([]);
  });
  it("waits on a short false end (a decimal, an abbreviation) until the field is complete", () => {
    expect(nextSentences({ text: "CPA 12.", complete: false }, 0).sentences).toEqual([]);
    expect(nextSentences({ text: "CPA 12.", complete: true }, 0).sentences).toEqual(["CPA 12."]);
  });
});

describe("Mo voice — speech queue and barge-in", () => {
  const run = (state: SpeechState, events: Parameters<typeof speechReduce>[1][]) => events.reduce<{ state: SpeechState; starts: string[] }>((acc, e) => { const r = speechReduce(acc.state, e); return { state: r.state, starts: r.start ? [...acc.starts, r.start] : acc.starts }; }, { state, starts: [] });
  it("says sentences one after the other", () => {
    const r = run(initialSpeech, [{ type: "say", text: "Un." }, { type: "say", text: "Deux." }, { type: "say", text: "Trois." }, { type: "ended" }, { type: "ended" }, { type: "ended" }]);
    expect(r.starts).toEqual(["Un.", "Deux.", "Trois."]);
    expect(r.state.speaking).toBe(false);
    expect(r.state.queue).toEqual([]);
  });
  it("« speak » replaces what is being said and what waits", () => {
    const r = run(initialSpeech, [{ type: "say", text: "Un." }, { type: "say", text: "Deux." }, { type: "say", text: "Urgent.", replace: true }]);
    expect(r.starts).toEqual(["Un.", "Urgent."]);
    expect(r.state.queue).toEqual([]);
    expect(r.state.generation).toBe(1);
  });
  it("the person starts talking: Mo stops, the queue is emptied, a late « ended » starts nothing", () => {
    const r = run(initialSpeech, [{ type: "say", text: "Un." }, { type: "say", text: "Deux." }, { type: "hush" }]);
    expect(r.state).toEqual({ speaking: false, current: null, queue: [], generation: 1 });
    const late = speechReduce(r.state, { type: "ended" });
    expect(late.start).toBeNull();
    expect(late.state.speaking).toBe(false);
  });
  it("ignores empty sentences", () => {
    expect(speechReduce(initialSpeech, { type: "say", text: "   " })).toEqual({ state: initialSpeech, start: null });
  });
});

describe("Mo voice — hands-free end-point (700 ms of silence)", () => {
  const feed = (levels: Array<[number, number]>) => { let st: VadState = vadInitial; const events: Array<[number, string]> = []; for (const [t, level] of levels) { const r = vadStep(st, level, t); st = r.state; if (r.event) events.push([t, r.event]); } return events; };
  it("starts on voice and ends after the silence", () => {
    const events = feed([[0, 0.02], [100, 0.3], [200, 0.4], [500, 0.3], [600, 0.02], [900, 0.02], [1200, 0.02], [1310, 0.02]]);
    expect(events).toEqual([[100, "start"], [1200, "end"]]); // 700 ms after the last voice at 500
  });
  it("a pause shorter than the silence does not end the sentence", () => {
    const events = feed([[0, 0.3], [400, 0.02], [800, 0.3], [1200, 0.02], [1500, 0.02], [1900, 0.02], [1950, 0.02]]);
    expect(events).toEqual([[0, "start"], [1500, "end"]]); // the 400 ms pause at 400 did not end it; 700 ms after 800 did
  });
  it("a short burst is noise: cancelled, nothing sent", () => {
    const events = feed([[0, 0.3], [100, 0.02], [900, 0.02]]);
    expect(events).toEqual([[0, "start"], [900, "cancel"]]);
  });
  it("silence alone never fires", () => {
    expect(feed([[0, 0.01], [1000, 0.05], [5000, 0.1]])).toEqual([]);
    expect(VAD_DEFAULT.silenceMs).toBe(700);
  });
});

describe("Quand Mo parle", () => {
  // Each line of the table of the spec: [case, outcome, auto, always, muted].
  const TABLE: Array<[string, SpokenOutcome, boolean, boolean, boolean]> = [
    ["carte posée, modifiée ou retirée, commande, page, verdict, lien, deck", { shown: true }, false, true, false],
    ["attente, « je compare… »", { waiting: true }, false, false, false],
    ["réponse en texte seul", {}, true, true, false],
    ["question", { question: true }, true, true, false],
    ["question avec une carte et des puces", { question: true, shown: true }, true, true, false],
    ["échec ou outil indisponible", { failed: true }, true, true, false],
    ["« dis-le-moi », « répète »", { asked: true, shown: true }, true, true, false],
    ["onglet masqué", { hidden: true }, false, false, false],
    ["onglet masqué, question", { hidden: true, question: true }, false, false, false],
  ];
  for (const [name, o, auto, always, muted] of TABLE) it(name, () => {
    expect(shouldSpeak("auto", o)).toBe(auto); expect(shouldSpeak("always", o)).toBe(always); expect(shouldSpeak("muted", o)).toBe(muted);
  });
  it("trois positions, « Voix si besoin » par défaut", () => {
    expect(VOICE_MODES.map((m) => m.mode)).toEqual(["auto", "always", "muted"]);
    expect([voiceModeOf(null), voiceModeOf("n'importe"), voiceModeOf("always"), voiceModeOf("muted")]).toEqual(["auto", "auto", "always", "muted"]);
  });
  it("dit deux phrases et 220 caractères au plus", () => {
    expect(spokenText("Un. Deux. Trois.")).toBe("Un. Deux.");
    expect(spokenText("**Seize** jours.")).toBe("Seize jours.");
    expect(spokenText(`Court. ${"mot ".repeat(80)}fin.`)).toBe("Court.");
    const long = spokenText("mot ".repeat(100)); expect(long.length).toBeLessThanOrEqual(220); expect(long.endsWith("…")).toBe(true);
  });
  it("« répète » et « dis-le-moi »", () => {
    for (const t of ["Répète.", "répète s'il te plaît", "lis-moi ça", "dis-le-moi", "redis"]) expect(asksToRepeat(t), t).toBe(true);
    for (const t of ["dis-moi le CPA de LPEV", "répète la même campagne", "lis-moi les chiffres de LPEV"]) expect(asksToRepeat(t), t).toBe(false);
    for (const t of ["lis-moi les chiffres de LPEV", "résume à voix haute"]) expect(asksAloud(t), t).toBe(true);
    expect(asksAloud("montre les chiffres de LPEV")).toBe(false);
  });
  it("la réponse en flux n'est jugée qu'entière", () => {
    const whole = '```mo\n{"say":"Seize jours.","cards":[]}\n```';
    for (let i = 1; i < whole.length - 5; i++) expect(streamedOutcome(whole.slice(0, i))).toBeNull();
    expect(streamedOutcome(whole)).toEqual({ say: "Seize jours.", shown: false, question: false });
    expect(streamedOutcome('{"say":"CPA en hausse","cards":[{"type":"note"}]}')?.shown).toBe(true);
    expect(streamedOutcome('{"say":"ok","cards":[],"update":[{"id":"a"}]}')?.shown).toBe(true);
    expect(streamedOutcome('{"say":"J\'ouvre","cards":[],"open":"/analyse"}')?.shown).toBe(true);
    expect(streamedOutcome('{"say":"Lequel ?","cards":[],"ask":{"question":"Lequel ?","options":["A"]}}')).toMatchObject({ shown: false, question: true });
  });
  it("un outil qui pose ou réécrit une carte compte comme affiché ; un déplacement à la main, non", () => {
    type C = { id: string; type: string } & Record<string, unknown>;
    const a: C = { id: "a", type: "table", x: 0, y: 0, rows: [["1"]] };
    const moved: C = { ...a, x: 300, z: 4 }, rewritten: C = { ...a, rows: [["2"]] };
    expect(boardChange([a], [a])).toEqual({ shown: false, question: false });
    expect(boardChange([a], [moved])).toEqual({ shown: false, question: false });
    expect(boardChange([a], [rewritten]).shown).toBe(true);
    expect(boardChange([a], [a, { id: "b", type: "kpis" }]).shown).toBe(true);
    expect(boardChange([a], []).shown).toBe(true);
    expect(boardChange([a], [a, { id: "q", type: "ask" }])).toEqual({ shown: false, question: true });
  });
  it("une carte « ask » est une question, pas un affichage", () => {
    const cards = [{ id: "q", type: "ask" }, { id: "k", type: "kpis" }];
    expect(cardsOutcome(["q"], cards)).toEqual({ shown: false, question: true });
    expect(cardsOutcome(["k"], cards)).toEqual({ shown: true, question: false });
    expect(cardsOutcome(undefined, cards)).toEqual({ shown: false, question: false });
  });
  it("la page et le dock ne parlent que par la règle (aucun appel direct à la voix, plus d'accusé de réception)", () => {
    for (const f of ["mo-page.tsx", "mo-dock.tsx"]) {
      const src = readFileSync(path.join(process.cwd(), "components/mo", f), "utf8");
      expect(src.match(/(?:speakRef|sayRef)\.current\(|\bvoice\.(?:speak|say)\(/g), f).toBeNull();
      expect(src, f).not.toMatch(/\bACKS\b|ackTimer/);
    }
  });
  it("le relais n'écrit aucun texte transcrit dans son journal", () => {
    const line = readFileSync(path.join(process.cwd(), "server/relay.mjs"), "utf8").split("\n").filter((l) => l.includes("[voice] stt"));
    expect(line).toHaveLength(1);
    expect(line[0].replace("out.text.length", "")).not.toContain("out.text");
  });
});
