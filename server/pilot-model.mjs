/**
 * The model of the fast loop: one small CLI session per person, without any
 * tool, kept warm by the pool of server/sessions.mjs, on the agency's own
 * Claude Max accounts (never Bedrock, no other service, no key).
 *
 * Measured on this host (CLI 2.1.347, 2026-12-15, outside the relay): first
 * word 0.5 to 0.8 s after the message on a warm session, with a tail at 2 s.
 * Two things make it so: no thinking (MAX_THINKING_TOKENS=0: with it, the same
 * model was seen thinking 12 s before its first order) and a turn cut short by
 * an « interrupt », which ends it in 20 to 60 ms and keeps the process.
 *
 * Nothing is written on disk (--no-session-persistence): what was read of the
 * person's page lives in the memory of that process and goes with it.
 */
import crypto from "node:crypto";
import { createTurnMeter } from "./relay-prompt.mjs";
import { PILOT_SYSTEM } from "./pilot-loop.mjs";

const ID_RE = /^claude-[a-z0-9.-]{3,60}$/;
const idOf = (v, dflt) => (ID_RE.test(String(v ?? "")) ? String(v) : dflt);
export const pilotModels = (env = process.env) => ({ quick: idOf(env.MO_PILOT_MODEL, "claude-haiku-5-5"), strong: idOf(env.MO_PILOT_MODEL_STRONG, "claude-sonnet-5-5") });
const NONE = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const add = (a, b) => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });

export const argsFor = (model) => [
  "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
  "--model", model, "--effort", "low", "--system-prompt", PILOT_SYSTEM, "--max-turns", "1",
  // No tool of any kind: no MCP server, no built-in, no settings of the host. All it can do is write lines.
  "--strict-mcp-config", "--restricted", "--tools", "", "--disallowedTools", "mcp__*", "--no-session-persistence",
];

/**
 * @param {object} d
 * @param {string} d.userId
 * @param {{ acquire: Function, warm: Function, warmAccount: Function }} d.pool
 * @param {{ pick: () => string, ok: (id: string) => boolean, spawn: (id: string) => object, refused: (id: string, text: string) => boolean }} d.accounts  `refused` marks an account that ran dry and says whether it did
 * @param {{ quick: string, strong: string }} [d.models]
 * @param {(m: string) => void} [d.log]
 */
export function createPilotModel({ userId, pool, accounts, models = pilotModels(), log = () => undefined }) {
  /** The two sessions of this person. `run` = the request each has followed from its start. */
  const minds = { quick: { key: `pilot:${userId}`, model: models.quick, id: null, cost: null, run: 0 }, strong: { key: `pilot-fort:${userId}`, model: models.strong, id: null, cost: null, run: 0 } };
  let run = 0; let busy = Promise.resolve(); let account = null;
  let spent = { cost: 0, tokens: { ...NONE }, asks: 0, strong: false };
  const signatureOf = (m) => crypto.createHash("sha256").update(argsFor(m.model).join("\0")).digest("hex").slice(0, 24);
  const fits = (m) => (m.id ? pool.warmAccount({ key: m.key, sessionId: m.id, signature: signatureOf(m), accountOk: accounts.ok }) : null);
  /** The process that fits, or the parameters of a new one. */
  function params(m) {
    let who = fits(m);
    if (!who) { m.id = crypto.randomUUID(); m.cost = null; m.run = 0; who = accounts.pick(); }
    return { key: m.key, sessionId: m.id, signature: signatureOf(m), account: who, accountOk: accounts.ok, args: argsFor(m.model), spawnOptions: accounts.spawn(who), transcriptPath: "/nonexistent/pilot" };
  }

  function ask(prompt, { onText = () => undefined, signal, image = null, strong = false } = {}) {
    const turn = busy.then(() => send(strong ? minds.strong : minds.quick, prompt, { onText, signal, image }));
    // The next question waits for the end of this turn: an interrupted one still has its count to give.
    busy = turn.catch(() => undefined);
    return turn;
  }
  function send(m, prompt, { onText, signal, image }) {
    if (signal?.aborted) return Promise.resolve({ ended: false });
    const p = params(m);
    const held = pool.acquire(p);
    if (!held) return Promise.resolve({ ended: false, error: "aucune session libre" });
    account = held.account; m.run = run; spent.asks++; if (m === minds.strong) spent.strong = true;
    const child = held.child; const meter = createTurnMeter({ resumed: m.cost !== null, stored: { cost: m.cost ?? 0 }, log });
    return new Promise((resolve) => {
      let ended = false; let error; let buffer = "";
      const stop = () => child.interrupt();
      signal?.addEventListener("abort", stop, { once: true });
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString(); const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
        for (const line of lines) {
          let e; try { e = JSON.parse(line); } catch { continue; }
          if (e.type === "stream_event") {
            meter.onStreamEvent(e.event);
            if (e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta" && !signal?.aborted) onText(e.event.delta.text);
          } else if (e.type === "result") {
            ended = e.subtype === "success" && !e.is_error;
            if (e.is_error && !signal?.aborted) { error = "le modèle n'a pas répondu"; accounts.refused(held.account, String(e.result ?? "")); }
            const s = meter.settle(e); Object.assign(m, meter.sessionFields());
            spent = { ...spent, cost: spent.cost + s.cost, tokens: add(spent.tokens, s.tokens) };
          }
        }
      });
      const over = (why) => {
        signal?.removeEventListener("abort", stop);
        // Cut before its result: what the stream showed is still counted.
        if (!meter.settled) { const seen = meter.observed(); if (seen) spent = { ...spent, tokens: add(spent.tokens, seen.tokens) }; m.id = null; }
        resolve({ ended: ended && !signal?.aborted, ...(error || (why && !ended && !signal?.aborted) ? { error: error ?? why } : {}) });
      };
      child.on("close", () => over("session fermée")); child.on("error", (e) => over(e.message));
      const content = image ? [{ type: "text", text: prompt }, { type: "image", source: { type: "base64", media_type: image.mime, data: image.image } }] : prompt;
      child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
      child.stdin.end();
    });
  }

  return {
    ask,
    /** A new request: neither session has followed it yet. */
    begin() { run++; },
    knows: (strong) => { const m = strong ? minds.strong : minds.quick; return m.run === run && !!fits(m); },
    /** Process started, then one word exchanged: the connection and the instructions are ready for the first real sentence. */
    async prewarm() {
      if (fits(minds.quick)) return pool.warm(params(minds.quick));
      const started = pool.warm(params(minds.quick));
      if (started.warm) await ask('Réponds seulement : done "prêt"');
      return started;
    },
    /** The turn being cut gives its count within a moment. */
    settled: (ms = 2000) => Promise.race([busy, new Promise((r) => { setTimeout(r, ms).unref?.(); })]),
    /** What was consumed since the last call (the warm-up included), for the ledger. */
    take() { const s = spent; spent = { cost: 0, tokens: { ...NONE }, asks: 0, strong: false }; return { ...s, account, model: s.strong ? models.strong : models.quick }; },
  };
}
