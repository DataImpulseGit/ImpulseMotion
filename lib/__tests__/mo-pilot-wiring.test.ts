import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EARLY_MS, answerTurn, answerWriter, continueInto, createPilot, creationTurn, newerSentence, readPilot } from "../../server/pilot.mjs";
import { asksCreation } from "../../server/create-ask.mjs";
import { argsFor, createPilotModel } from "../../server/pilot-model.mjs";
import { createJob, endedByStop } from "../../server/jobs.mjs";
import * as pool from "../../server/sessions.mjs";
import { parseMoAnswer } from "@/lib/mo/model";
import { LastSentence, creationProof, saidOrTyped } from "@/lib/mo/pilot";
import { QUEUE_MAX, enqueuePhrase, type QueuedPhrase } from "@/lib/mo/conversation";
import { CREATE_MS, judgeClick } from "../../extension/rules.mjs";
import { button, el, type El } from "./mon-chrome-cases";

// ── A « claude » that speaks the protocol of the real one (stream-json, interrupt), and writes what the test told it ──
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mo-pilot-")); const SCRIPT = path.join(dir, "script.json"); const SEEN = path.join(dir, "seen.log");
const CLI = `#!${process.execPath}
const fs=require("fs");const out=(o)=>process.stdout.write(JSON.stringify(o)+"\\n");let cost=0,cut=null,buf="";
fs.appendFileSync(${JSON.stringify(SEEN)},JSON.stringify({start:process.pid,args:process.argv.slice(2),thinking:process.env.MAX_THINKING_TOKENS,secret:process.env.RELAY_SHARED_SECRET||""})+"\\n");
process.stdin.on("data",(d)=>{buf+=d;const l=buf.split("\\n");buf=l.pop();for(const x of l)if(x.trim())on(JSON.parse(x))});process.stdin.on("end",()=>process.exit(0));
function end(subtype,text){cost+=0.001;out({type:"result",subtype,is_error:subtype!=="success",result:text||"",total_cost_usd:cost,usage:{input_tokens:2,output_tokens:9,cache_read_input_tokens:50,cache_creation_input_tokens:5},modelUsage:{},num_turns:1})}
function on(m){
 if(m.type==="control_request"){out({type:"control_response",response:{subtype:"success",request_id:m.request_id}});if(cut){cut();cut=null}return}
 const text=typeof m.message.content==="string"?m.message.content:m.message.content.map(c=>c.text||"[image]").join(" ");
 fs.appendFileSync(${JSON.stringify(SEEN)},JSON.stringify({ask:text,pid:process.pid})+"\\n");
 const rules=JSON.parse(fs.readFileSync(${JSON.stringify(SCRIPT)},"utf8"));const r=rules.find(x=>text.includes(x.when))||{say:'done "prêt"'};
 out({type:"system",subtype:"init"});if(r.limit)return end("success_",r.limit);
 const parts=r.say.split(/(?<=\\n)/);let i=0,t=null;cut=()=>{clearTimeout(t);end("error_during_execution")};
 out({type:"stream_event",event:{type:"message_start",message:{usage:{input_tokens:2}}}});
 (function next(){if(i>=parts.length){cut=null;return end("success",r.say)}out({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:parts[i++]}}});t=setTimeout(next,r.gap||1)})();
}`;
const script = (rules: Array<{ when: string; say?: string; gap?: number; limit?: string }>) => fs.writeFileSync(SCRIPT, JSON.stringify(rules));
const seen = () => fs.readFileSync(SEEN, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { ask?: string; pid?: number; start?: number; args?: string[]; thinking?: string; secret?: string });
const asks = () => seen().filter((s) => s.ask);
beforeAll(() => { fs.writeFileSync(path.join(dir, "claude"), CLI, { mode: 0o755 }); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const USER = "user_pilot_1"; const BOARD = "board1";
const refusedBy: string[] = [];
/** The cut turn takes its time to give its count. */
const slow = <T extends { settled: (ms?: number) => Promise<unknown> }>(ms: number, m: T): T => (ms ? { ...m, settled: async () => { await wait(ms); await m.settled(); } } : m);
/** One person, their tab, and the fast loop around them. */
function rig(items: El[], { settling = 0 } = {}) {
  fs.writeFileSync(SEEN, "");
  const tab = { items: items.map((e, i) => ({ ...e, key: `1.${i}`, value: "" })), played: [] as string[], block: null as null | { code: string; message: string }, watchers: new Set<() => void>(), link: {} as object | null, linkedFn: (() => undefined) as (u: string) => void };
  const hold = (code: string, message: string, label = "") => { throw Object.assign(new Error(message), { code, label }); };
  const pilot = createPilot({
    log: (m: string) => { logs.push(m); },
    bridge: {
      act: async (_u: string, action: string, args: Record<string, unknown>, o?: { guard?: () => boolean }) => {
        await wait(1); if (tab.block) hold(tab.block.code, tab.block.message);
        if (action === "look") return { url: "https://ads.google.com/aw/campaigns", text: "Campagnes", scrollY: 0, height: 0, note: "", elements: tab.items.map((e) => ({ key: e.key, role: e.role, name: e.name, value: e.value, row: "" })) };
        const e = tab.items.find((x) => x.key === args.key);
        if (action === "click") { const v = judgeClick(e) as { ok: boolean; code: string; message: string; label: string }; if (!v.ok) hold(v.code, v.message, v.label); }
        if (o?.guard && !o.guard()) hold("stopped", "arrêtée");
        if (action === "type" && e) e.value = String(args.text);
        tab.played.push(`${action} ${e?.name ?? ""}`);
        return { url: "https://ads.google.com/aw/campaigns", react: 1, moved: true, note: "", ...(action === "type" ? { value: e?.value } : {}) };
      },
      block: () => tab.block ?? (tab.link ? null : { code: "closed", message: "plus partagé" }), watch: (_u: string, fn: () => void) => { tab.watchers.add(fn); return () => tab.watchers.delete(fn); }, onLinked: (fn: (u: string) => void) => { tab.linkedFn = fn; }, linked: () => tab.link,
    },
    modelFor: (userId: string) => slow(settling, createPilotModel({ userId, pool, accounts: { pick: () => "host", ok: () => true, refused: (_id: string, t: string) => { refusedBy.push(t); return true; }, spawn: () => ({ cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin`, MAX_THINKING_TOKENS: "0" }, stdio: ["pipe", "pipe", "pipe"] }) } })),
  });
  open.push(pilot);
  return { tab, pilot, take: (code: string) => { tab.block = { code, message: "La personne a la main" }; for (const fn of tab.watchers) fn(); } };
}
const open: Array<{ close: () => void }> = []; const logs: string[] = [];
afterEach(() => { for (const p of open.splice(0)) p.close(); pool.evictAll("test"); logs.length = 0; });

/** The job's side of the answer: what the page receives. */
function sink() {
  const closers: Array<() => void> = []; const s = { writableEnded: false, events: [] as Array<{ type: string; text?: string; cost?: number; model?: string }>, text: "", write(c: string) { for (const l of c.split("\n")) if (l.startsWith("data:")) { const e = JSON.parse(l.slice(5)); s.events.push(e); if (e.type === "delta") s.text += e.text; } return true; }, end() { s.writableEnded = true; }, on(_e: string, fn: () => void) { closers.push(fn); return s; }, stop: () => closers.forEach((f) => f()) };
  return s;
}
const ask = (message: string, more: object = {}) => ({ userId: USER, boardId: BOARD, message, recent: "", sessionKey: "mo:board1:browser", ...more });
const field = (name: string) => el({ name, kind: "field" });

describe("Boucle rapide — de bout en bout dans le relais", () => {
  it("une demande : jouée dans l'onglet, répondue comme un tour ordinaire, comptée", async () => {
    script([{ when: "NOUVELLE DEMANDE", say: 'say "Je mets 50."\ntype #1 "50"\nclick #2\ndone "Le budget affiche 50."', gap: 5 }]);
    const r = rig([field("Budget"), button("Suivant")]); const s = sink();
    expect(await r.pilot.serve(ask("mets 50 de budget"), s)).toEqual({ answered: true });
    expect(r.tab.played).toEqual(["type Budget", "click Suivant"]);
    expect(parseMoAnswer(s.text).say).toBe("Je mets 50. J'ai rempli « Budget » avec « 50 » et cliqué « Suivant »."); expect(s.writableEnded).toBe(true);
    expect(s.events.map((e) => e.type)).toEqual(["activity", "delta", "delta", "usage", "done"]);
    expect(s.events.find((e) => e.type === "usage")).toMatchObject({ cost: 0.001, model: "claude-haiku-5-5", provider: "subscription" });
    expect(logs.join("\n")).not.toMatch(/Budget|50 de|ads\.google/);
  });
  it("la session est chaude, sans outil, sans réflexion, sans trace sur disque, et sert d'une demande à l'autre", async () => {
    script([{ when: "réponds", say: 'done "prêt"' }, { when: "NOUVELLE DEMANDE", say: 'done "La page Campagnes est ouverte."' }]);
    const r = rig([button("Suivant")]); r.tab.linkedFn(USER); await expect.poll(() => asks().length).toBe(1);
    await wait(20); await r.pilot.serve(ask("où suis-je"), sink()); await r.pilot.serve(ask("et là"), sink());
    const starts = seen().filter((x) => x.start); expect(starts.length).toBe(1); expect(new Set(asks().map((a) => a.pid)).size).toBe(1);
    const args = starts[0].args!; expect(args[args.indexOf("--tools") + 1]).toBe(""); expect(args).toContain("--strict-mcp-config"); expect(args).not.toContain("--mcp-config"); expect(args).toContain("--no-session-persistence"); expect(starts[0].thinking).toBe("0");
    expect(argsFor("x").join(" ")).not.toMatch(/bedrock|--allowedTools/);
  });
  it("le tour est coupé sans tuer le processus : la demande suivante reste chaude", async () => {
    script([{ when: "premiere", say: `click #1\n${'say "bla"\n'.repeat(60)}`, gap: 20 }, { when: "NOUVELLE DEMANDE", say: 'done "Voilà la page."' }]);
    const r = rig([button("Publier")]); const s = sink(); const t0 = Date.now(); await r.pilot.serve(ask("premiere"), s);
    expect(Date.now() - t0).toBeLessThan(900); expect(s.text).toContain("Ce clic est pour toi"); expect(r.tab.played).toEqual([]);
    await r.pilot.serve(ask("seconde"), sink()); expect(seen().filter((x) => x.start).length).toBe(1);
  });
  it("stop : plus rien ne part, la réponse se ferme proprement", async () => {
    script([{ when: "NOUVELLE", say: "click #1\nclick #1\nclick #1\nclick #1\n", gap: 25 }]);
    const r = rig([button("Suivant")]); const s = sink(); const p = r.pilot.serve(ask("avance"), s);
    await expect.poll(() => r.tab.played.length).toBeGreaterThan(0); s.stop(); const n = r.tab.played.length; await p; await wait(80);
    expect(r.tab.played.length).toBe(n); expect(parseMoAnswer(s.text).say).toContain("Arrêté"); expect(s.writableEnded).toBe(true);
  });
  it("main reprise pendant le lot : arrêt immédiat ; main déjà prise : dit sans appeler le modèle", async () => {
    script([{ when: "NOUVELLE", say: "click #1\nclick #1\nclick #1\n", gap: 25 }]);
    const r = rig([button("Suivant")]); const s = sink(); const p = r.pilot.serve(ask("avance"), s);
    await expect.poll(() => r.tab.played.length).toBeGreaterThan(0); r.take("human"); const n = r.tab.played.length; await p; await wait(60);
    expect(r.tab.played.length).toBe(n); expect(parseMoAnswer(s.text).say).toContain("Tu as la main");
    const before = asks().length; const s2 = sink(); await r.pilot.serve(ask("avance encore"), s2); expect(asks().length).toBe(before); expect(s2.text).toContain("Tu as la main");
  });
});

describe("Boucle rapide — repli sur le parcours actuel", () => {
  it("onglet absent, page hors liste : la main passe, sans rien avoir écrit", async () => {
    const r = rig([button("Suivant")]); r.tab.link = null; const s = sink();
    expect(await r.pilot.serve(ask("avance"), s)).toMatchObject({ answered: false, note: "" }); expect(s.text).toBe(""); expect(s.writableEnded).toBe(false);
    r.tab.link = {}; r.tab.block = { code: "site", message: "hors liste" }; expect(await r.pilot.serve(ask("avance"), sink())).toMatchObject({ answered: false });
  });
  it("compte saturé : signalé, et la demande part par le parcours ordinaire", async () => {
    script([{ when: "NOUVELLE", limit: "Claude AI usage limit reached" }]); const s = sink();
    expect(await rig([button("Suivant")]).pilot.serve(ask("avance"), s)).toMatchObject({ answered: false }); expect(refusedBy.at(-1)).toContain("limit"); expect(s.text).toBe("");
  });
  it("demande qui n'est pas pour la page : passe la main avec ce qui est déjà fait et ce que ça a coûté", async () => {
    script([{ when: "NOUVELLE DEMANDE", say: 'type #1 "50"\ntools "comparer à Meta"' }]); const r = rig([field("Budget")]);
    const out = await r.pilot.serve(ask("mets 50 et compare"), sink()) as { answered: boolean; note: string; carried: { cost: number } };
    expect(out).toMatchObject({ answered: false, carried: { cost: 0.001 } }); expect(out.note).toContain("rempli « Budget »"); expect(out.note).toContain("sans refaire");
  });
  it("ce que la boucle a fait est raconté au parcours ordinaire, une fois", async () => {
    script([{ when: "compare", say: 'tools "x"' }, { when: "NOUVELLE DEMANDE", say: 'click #1\ndone "C\'est avancé."' }]); const r = rig([button("Suivant")]);
    await r.pilot.serve(ask("avance"), sink());
    expect((await r.pilot.serve(ask("compare"), sink()) as { note: string }).note).toMatch(/La personne : avance[^]*cliqué « Suivant »/);
    expect((await r.pilot.serve(ask("compare"), sink()) as { note: string }).note).toBe("");
  });
  it("une phrase déjà dite : la réponse ordinaire finit dans le même JSON", () => {
    for (const [answer, say, cards] of [['{"say":"Fini.","cards":[{"type":"note","title":"T","markdown":"m"}]}', "Je regarde. Fini.", 1], ["Voilà la suite.", "Je regarde. Voilà la suite.", 0], ["", "Je regarde.", 0]] as const) {
      const s = sink(); const w = answerWriter(s); w.say("Je regarde.");
      const c = continueInto(s, w); if (answer) c.write(`data: ${JSON.stringify({ type: "delta", text: answer })}\n\n`); c.write('data: {"type":"done"}\n\n'); c.end();
      const a = parseMoAnswer(s.text); expect([a.say, a.cards.length]).toEqual([say, cards]); expect(s.writableEnded).toBe(true);
    }
  });
  it("sans la part « pilot » de l'app, ou sans personne : parcours ordinaire", () => {
    expect(readPilot({ mo: { userId: USER, boardId: BOARD } })).toBeNull(); expect(readPilot({ pilot: { message: "x" } })).toBeNull(); expect(readPilot({ pilot: { message: "x" }, mo: { userId: "../etc" } })).toBeNull();
    expect(readPilot({ pilot: { message: " va ", recent: [{ role: "user", content: "a" }, { role: "assistant", content: "b\nc" }] }, mo: { userId: USER, boardId: BOARD } })).toEqual({ userId: USER, boardId: BOARD, message: "va", recent: "La personne : a\nMo : b c" });
  });
});

/** handleChat as it is written in the relay, with what it waits for and what it launches given by the test. */
function handleChatOf({ lock, runChat }: { lock: () => Promise<unknown>; runChat: (...a: unknown[]) => Promise<unknown> }) {
  const src = fs.readFileSync(path.join(__dirname, "../../server/relay.mjs"), "utf8"); const from = src.indexOf("async function handleChat("); const code = src.slice(from, src.indexOf("\n}\n", from) + 2);
  return new Function("jobs", "acquireSessionLock", "runChat", "SESSION_KEY_RE", "activeTurns", "MAX_CONCURRENT_TURNS", "failChat", "RELAY_BUSY_MESSAGE", "SESSION_BUSY_MESSAGE", `${code}; return handleChat;`)({ endedByStop }, lock, runChat, /^[a-z0-9:]+$/, 0, 6, () => { throw new Error("failChat"); }, "", "") as (...a: unknown[]) => Promise<void>;
}
describe("Boucle rapide — arrêt pendant le passage de relais (S4.17)", () => {
  const body = { sessionKey: "mo:board1:browser", messages: [{ role: "user", content: "mets 50 et compare" }] };
  const start = (r: ReturnType<typeof rig>, chat: (...a: never[]) => Promise<unknown>) => { const job = createJob({}); return { job, over: answerTurn({ pilot: r.pilot, ask: ask("mets 50 et compare"), ...body, sink: job.sink, chat: chat as never }) }; };
  const HAND = [{ when: "NOUVELLE DEMANDE", say: 'type #1 "50"\ntools "comparer à Meta"' }];
  it("stop pendant que le tour coupé rend son compte : le parcours ordinaire n'est jamais appelé", async () => {
    script(HAND); const r = rig([field("Budget")], { settling: 150 }); let called = 0; const { job, over } = start(r, async () => { called++; });
    await expect.poll(() => logs.some((l) => l.includes("handover"))).toBe(true); expect(job.stop()).toBe(true); await over;
    expect(called).toBe(0); expect(job.status).toBe("stopped"); expect(job.sink.writableEnded).toBe(true);
    expect(parseMoAnswer(job.text).say).toBe("Arrêté. J'avais rempli « Budget » avec « 50 »."); expect(job.usage).toMatchObject({ cost: 0.001 });
  });
  it.each([["", "Arrêté. J'avais"], ['say "Je mets 50."\n', "Je mets 50. Arrêté. J'avais"]])("stop pendant la préparation du parcours ordinaire (%j) : aucun tour ne part, la réponse se ferme", async (first, text) => {
    script([{ when: "NOUVELLE DEMANDE", say: `${first}${HAND[0].say}` }]); const r = rig([field("Budget")]); let ran = 0; let waiting = false; let released = 0;
    const handleChat = handleChatOf({ lock: async () => { waiting = true; await wait(80); return { release: () => { released++; } }; }, runChat: async () => { ran++; } });
    const { job, over } = start(r, (async (messages: unknown, out: unknown, more: object) => handleChat(messages, [], null, out, "", 0, null, null, { sessionKey: body.sessionKey, ...more })) as never);
    await expect.poll(() => waiting).toBe(true); expect(job.stop()).toBe(true); await over;
    expect([ran, released]).toEqual([0, 1]); expect(job.status).toBe("stopped"); expect(parseMoAnswer(job.text).say).toContain(text); expect(job.usage).toMatchObject({ cost: 0.001 });
  });
  it("sans boucle rapide, stop pendant la préparation : rien ne part non plus ; sans stop, tout part", async () => {
    let ran = 0; const handleChat = handleChatOf({ lock: async () => { await wait(30); return { release: () => undefined }; }, runChat: async () => { ran++; } });
    const play = (stop: boolean) => { const job = createJob({}); const over = answerTurn({ pilot: null, ask: null, ...body, sink: job.sink, chat: (m: unknown, out: unknown, more: object) => handleChat(m, [], null, out, "", 0, null, null, { sessionKey: body.sessionKey, ...more }) }); if (stop) job.stop(); return over.then(() => job); };
    expect((await play(true)).status).toBe("stopped"); expect(ran).toBe(0); await play(false); expect(ran).toBe(1);
  });
  it("un écouteur posé après le stop est prévenu tout de suite ; dans runChat, rien n'est attendu entre le dernier contrôle et cet écouteur", () => {
    const job = createJob({}); job.sink.on("close", () => undefined); job.stop(); let told = false; job.sink.on("close", () => { told = true; }); expect(told).toBe(true); expect(job.sink.stopped).toBe(true);
    const src = fs.readFileSync(path.join(__dirname, "../../server/relay.mjs"), "utf8"); const run = src.slice(src.indexOf("async function runChat("));
    const check = run.indexOf("jobs.endedByStop(res"); const listener = run.indexOf('res.on("close"'); const launch = run.indexOf("sessionPool.acquire(");
    expect(check).toBeGreaterThan(0); expect(launch).toBeGreaterThan(check); expect(listener).toBeGreaterThan(launch);
    expect(run.slice(check, listener)).not.toMatch(/\bawait\b/); expect(run.slice(0, launch)).not.toMatch(/\bspawn\(/);
  });
});

describe("Boucle rapide — départ anticipé dans le relais (S4.21)", () => {
  const early = (r: ReturnType<typeof rig>, text: string, more: object = {}) => r.pilot.early({ userId: USER, boardId: BOARD, text, recent: [], ...more });
  const S = [{ when: "NOUVELLE DEMANDE", say: 'say "Je mets 50."\ntype #1 "50"\ndone "Le budget affiche 50."' }];
  it("phrase finale identique : les lignes retenues partent, sans second appel", async () => {
    script(S); const r = rig([field("Budget")]); expect(early(r, "mets 50 € de budget")).toMatchObject({ started: true });
    await expect.poll(() => asks().length).toBe(1); await wait(40); expect(r.tab.played).toEqual([]);
    const s = sink(); await r.pilot.serve(ask("Mets 50 euros de budget, s'il te plaît."), s);
    expect(r.tab.played).toEqual(["type Budget"]); expect(asks().length).toBe(1); expect(s.text).toContain("J'ai rempli « Budget » avec « 50 »."); expect(logs.join()).toContain("départ anticipé de");
  });
  it("montant, nom ou négation changés : jeté, et la vraie demande repart de zéro", async () => {
    for (const final of ["mets 500 € de budget", "mets 50 € de budget Merci", "mets 50 € de budget sur Noël", "ne mets pas 50 € de budget"]) {
      script([{ when: `: ${final}`, say: 'done "Je ne trouve pas cette campagne."' }, ...S]); const r = rig([field("Budget")]); early(r, "mets 50 € de budget"); await expect.poll(() => asks().length).toBe(1); await wait(20);
      const s = sink(); await r.pilot.serve(ask(final), s); expect(r.tab.played, final).toEqual([]); expect(asks().length, final).toBe(2); expect(s.text).toContain("Je ne trouve pas cette campagne"); r.pilot.close(); pool.evictAll("t");
    }
  });
  it("jamais de phrase finale, annulation, autre tableau : rien n'est joué", async () => {
    script(S); const r = rig([field("Budget")]); early(r, "mets 50 € de budget"); await wait(60); expect(early(r, "", { cancel: true })).toMatchObject({ started: false }); await wait(30); expect(r.tab.played).toEqual([]);
    early(r, "mets 50 € de budget"); await expect.poll(() => asks().length).toBeGreaterThan(1); const s = sink(); await r.pilot.serve(ask("mets 50 € de budget", { boardId: "board2" }), s); expect(r.tab.played).toEqual(["type Budget"]);
    expect(EARLY_MS).toBeLessThanOrEqual(30_000);
  });
  it("un seul à la fois : le nouveau remplace, le même n'est pas relancé", async () => {
    script(S); const r = rig([field("Budget")]); early(r, "mets 50 de"); expect(early(r, "mets 50 de")).toMatchObject({ reason: "déjà en cours" }); expect(early(r, "mets 50 de budget")).toMatchObject({ reason: "lancé" });
    await wait(60); expect(logs.filter((l) => l.includes("jeté")).length).toBe(1); expect(r.tab.played).toEqual([]);
  });
  it("sans texte partiel, ou onglet indisponible : parcours normal", async () => {
    script(S); const r = rig([field("Budget")]); expect(early(r, "")).toMatchObject({ started: false }); r.tab.link = null; expect(early(r, "mets 50")).toMatchObject({ started: false }); r.tab.link = {};
    await r.pilot.serve(ask("mets 50 de budget"), sink()); expect(r.tab.played).toEqual(["type Budget"]);
  });
});

describe("« Crée la campagne » : la preuve vient de la phrase de la personne", () => {
  it("demandé en clair : oui", () => {
    for (const t of ["crée la campagne", "Crée la campagne.", "Mo, crée la campagne", "ok crée la campagne maintenant", "C'est bon, crée la campagne s'il te plaît", "mets le budget à 50 et crée la campagne", "Parfait, vas-y, crée-la", "crée une campagne Search à 50 € par jour", "Crée la campagne Performance Max avec un budget de 1 500 euros.", "tu peux créer la campagne", "clique sur Créer la campagne", "créez la campagne", "oui, crée cette campagne", "crée la nouvelle campagne, merci !"]) expect(asksCreation(t), t).toBe(true);
  });
  it("nié, demandé, remis à plus tard, raconté, cité, ou autre chose : non", () => {
    for (const t of ["ne crée pas la campagne", "Ne crée pas la campagne !", "crée la campagne, non attends", "crée pas la campagne", "surtout ne crée rien", "crée la campagne ?", "tu peux créer la campagne ?", "est-ce que tu crées la campagne", "comment créer la campagne", "quand tu auras fini, crée la campagne", "crée la campagne demain", "crée la campagne si le budget est bon",
      "la campagne est créée", "tu as créé la campagne", "crée la campagne en brouillon", "écris « crée la campagne » dans le titre", "écris dans le titre : crée la campagne", "il a dit crée la campagne", "crée un tableau de la campagne", "crée une audience", "crée les campagnes", "publie la campagne", "oui", "vas-y", "continue", "crée la campagne sur Meta", "prépare la campagne", "crée la camp", "", null]) expect(asksCreation(t as string), String(t)).toBe(false);
  });
  it("la personne garde ce clic, le remet à plus tard, cite quelqu'un, ou dit autre chose après l'ordre : non", () => {
    for (const t of ["Créer la campagne, je m'en occupe.", "Créer la campagne, c'est moi.", "Créer la campagne est interdit", "Créer la campagne reste à ma main", "prépare tout, créer la campagne c'est mon clic", "crée la campagne moi-même", "crée la campagne jusqu'au dernier écran", "crée la campagne jusqu'au dernier écran, je cliquerai", "crée la campagne et laisse-moi cliquer", "crée la campagne puis laisse-moi valider",
      "crée la campagne mardi", "crée la campagne la semaine prochaine", "crée la campagne à 18h", "crée la campagne à 18 h", "crée la campagne dès validation du client", "crée la campagne à condition que le client valide", "Paul m'a dit, crée la campagne", "Paul m'a dit. Crée la campagne.",
      // The infinitive alone, the unfinished, a name nobody can tell from a date, an hour without a currency, a step before that is not the budget.
      "créer la campagne", "Créer la campagne.", "crée la", "crée la campagne à", "crée la campagne Noël", "crée la campagne Search mardi", "crée la campagne à 50", "crée la campagne à 50 € mardi", "ne fais rien, crée la campagne", "prépare tout et crée la campagne", "mets le budget à 50 demain et crée la campagne", "mets le budget à 50 et ne crée pas la campagne", "crée la campagne, je rigole", "crée la campagne… ou pas", "il faut créer la campagne", "tu peux créer la campagne quand tu veux", "clique sur créer la campagne demain", "crée-la mardi", "crée la campagne et publie"]) expect(asksCreation(t), t).toBe(false);
  });
  /** What the page, the route and the relay do together, with the real queue: the person speaks at the given moments, and `relay` hears it. */
  const person = (userId: string) => {
    const last = new LastSentence(); let queue: QueuedPhrase[] = []; const given: Array<{ board: string; ms: number }> = []; let held = false;
    const bridge = { revoke: () => { held = false; }, allow: (_u: string, board: string, _s: () => boolean, ms: number) => { held = true; given.push({ board, ms }); return () => { held = false; }; } };
    return {
      given, right: () => held,
      /** Said while Mo works → false when the queue did not take it. */
      during(text: string, at: number, correction = false) { last.heard(at); newerSentence(userId, at); bridge.revoke(); const r = enqueuePhrase(queue, { id: at, text, via: "voice", at }, correction); queue = r.queue; return r.accepted; },
      turn(text: string, at: number, now = at) { last.heard(at); return creationTurn({ mo: { userId, boardId: BOARD }, pilot: { message: text, ...creationProof({ said: at, waitedMs: now - at, newer: last.since(at) }, "voice") } }, bridge); },
      next(now: number) { const [q, ...rest] = queue; queue = rest; return this.turn(q.text, q.at!, now); },
    };
  };
  it("« crée la campagne » puis « finalement non » dans la file : aucun droit, même retirée de la file", () => {
    const t = Date.now(); const p = person("user_file1"); p.during("crée la campagne", t); p.during("finalement laisse tomber", t + 2000); p.next(t + 5000); expect(p.given).toEqual([]);
    const alone = person("user_file2"); alone.during("crée la campagne", t); alone.next(t + 5000); expect(alone.given).toEqual([{ board: BOARD, ms: CREATE_MS - 5000 }]);
    // A correction goes first in the queue: the older order behind it is still not the last sentence.
    const c = person("user_file3"); c.during("crée la campagne", t); c.during("non, je voulais plutôt voir le budget", t + 1000, true); c.next(t + 2000); c.next(t + 9000); expect(c.given).toEqual([]);
  });
  it("file pleine : la phrase refusée reprend quand même le droit, et les plus anciennes n'en ont plus", () => {
    const t = Date.now(); const p = person("user_file4"); p.turn("crée la campagne", t); expect(p.right()).toBe(true);
    for (let i = 1; i <= QUEUE_MAX; i++) expect(p.during(i === QUEUE_MAX ? "crée la campagne" : "montre le budget", t + i)).toBe(true);
    const given = p.given.length; expect(p.during("non, ne la crée pas", t + 10)).toBe(false); expect(p.right()).toBe(false);
    for (let i = 1; i <= QUEUE_MAX; i++) p.next(t + 1000); expect(p.given.length).toBe(given);
  });
  it("la phrase contraire arrive au relais avant le tour, sans que la page l'ait su : aucun droit", () => {
    const seen: number[] = []; const u = "user_file5"; const t = Date.now(); const bridge = { revoke: () => undefined, allow: (_u: string, _b: string, _s: () => boolean, ms: number) => { seen.push(ms); return () => undefined; } };
    const turn = (said: unknown, ageMs: unknown = 0) => creationTurn({ mo: { userId: u, boardId: BOARD }, pilot: { message: "crée la campagne", real: true, said, ageMs } }, bridge);
    newerSentence(u, t + 1000); turn(t); expect(seen).toEqual([]); turn(t + 1000); turn(t + 3000); expect(seen).toEqual([CREATE_MS, CREATE_MS]);
  });
  it("dite il y a plus de 3 minutes : aucun droit ; un peu avant, seulement ce qui reste", () => {
    const t = Date.now() - 10 * 60_000; const p = person("user_vieux"); p.turn("crée la campagne", t, t + CREATE_MS); p.turn("crée la campagne", t, t + CREATE_MS + 60_000); expect(p.given).toEqual([]);
    p.turn("crée la campagne", t, t + CREATE_MS - 1000); expect(p.given).toEqual([{ board: BOARD, ms: 1000 }]);
  });
  it("ce que la page envoie de travers ne vaut pas preuve", () => {
    const said = Date.now(); expect(creationProof({ said, waitedMs: 2000 }, "text", 300)).toEqual({ real: true, said, ageMs: 2300 }); expect(creationProof({ said }, "conversation")).toMatchObject({ real: true, ageMs: 0 });
    for (const b of [{}, { said: "1" }, { said, newer: true }, { said, waitedMs: -5 }, { said, waitedMs: "9" }, { said, waitedMs: null }, { said: NaN }]) expect(creationProof(b, "voice"), JSON.stringify(b)).toMatchObject({ real: false });
    expect(creationProof({ said }, "click").real).toBe(false); expect(creationProof({ said }, undefined).real).toBe(false);
  });
  it("la page : toute phrase reprend le droit avant la file, les ordres à Mo compris ; « Réessayer » n'est pas une demande", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../components/mo/mo-page.tsx"), "utf8"); const send = src.slice(src.indexOf("const send = useCallback")); const at = (s: string) => { const i = send.indexOf(s); expect(i, s).toBeGreaterThan(0); return i; };
    expect(at("lastSentence.current.heard(at)")).toBeLessThan(at("newer: true, said: at")); expect(at("newer: true, said: at")).toBeLessThan(at("orderRef.current(t")); expect(at("orderRef.current(t")).toBeLessThan(at("enqueuePhrase("));
    expect(send).toContain("said: at, ...(opts.again || lastSentence.current.since(at) ? { newer: true } : {})"); expect(src).toContain("{ via: lastVia.current, again: true }"); expect(src).toContain("saidAt: next.at");
    const route = fs.readFileSync(path.join(__dirname, "../../app/api/mo/[id]/chat/route.ts"), "utf8"); expect(route).toContain("...creationProof(body, parseVia(body.via), Date.now() - t0)");
  });
  it("seule une phrase dite ou tapée compte ; la suivante reprend le droit", () => {
    const seen: string[] = []; const bridge = { revoke: (u: string) => { seen.push(`reprend ${u}`); }, allow: (u: string, b: string) => { seen.push(`donne ${u} ${b}`); return () => { seen.push("fin"); }; } };
    const turn = (pilot: object | undefined) => { seen.length = 0; creationTurn({ mo: { userId: USER, boardId: BOARD }, ...(pilot ? { pilot: { said: Date.now(), ageMs: 0, ...pilot } } : {}) }, bridge)(); return [...seen]; };
    expect(turn({ message: "crée la campagne", real: true })).toEqual([`reprend ${USER}`, `donne ${USER} ${BOARD}`, "fin"]);
    for (const p of [{ message: "crée la campagne" }, { message: "crée la campagne", real: "true" }, { message: "ne crée pas la campagne", real: true }, { message: "continue", recent: [{ role: "user", content: "crée la campagne" }], real: true }, { message: "crée la campagne", real: true, said: undefined }, { message: "crée la campagne", real: true, ageMs: undefined }, { message: "crée la campagne", real: true, ageMs: -1 }, undefined]) expect(turn(p)).toEqual([`reprend ${USER}`]);
    expect([undefined, "click", "text", "voice", "conversation"].map((v) => saidOrTyped(v as never))).toEqual([false, false, true, true, true]);
  });
  it("une phrase anticipée ne donne aucun droit : le relais ne le lit que sur le tour fini", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../server/relay.mjs"), "utf8");
    expect(src.match(/creationTurn\(/g)).toHaveLength(1); expect(src.match(/allowCreation/g)).toHaveLength(1);
    const early = src.slice(src.indexOf('"/api/pilot/early"')); expect(early.slice(0, early.indexOf("pilot.early("))).toMatch(/newerSentence\(body\.userId, body\.said\); tabBridge\.revokeCreation/); expect(early.slice(0, early.indexOf("pilot.early("))).not.toContain("allow");
  });
});
