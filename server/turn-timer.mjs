/**
 * Where the time of a turn of Mo goes, in one line of the relay's log:
 * belt, warm or cold process, first sign of the model, first tool, first
 * card, end, how many calls of the model, time spent in the tools. Durations
 * and names of tools only — never a word of what was said, read or answered.
 */

const s = (ms) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)}s`);
const shortName = (name) => String(name ?? "").replace(/^mcp__/, "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60);

/** @param {{ belt: string, now?: () => number }} opts */
export function createTurnTimer({ belt, now = Date.now }) {
  const t0 = now();
  const at = () => now() - t0;
  /** @type {Record<"spawned" | "model" | "tool" | "card" | "text", number | null>} */
  const first = { spawned: null, model: null, tool: null, card: null, text: null };
  const mark = (k) => { if (first[k] === null) first[k] = at(); };
  const open = new Map(); // tool call id → { name, at }
  const tools = [];
  let warm = false;
  let calls = 0;
  let toolMs = 0;
  let searches = 0;
  let written = false;
  return {
    /** The process is there (warm, or starting). @param {boolean} isWarm */
    spawned(isWarm) { warm = isWarm; mark("spawned"); },
    modelCall() { calls++; mark("model"); },
    text() { mark("text"); },
    /** @param {string} id @param {string} name */
    toolCall(id, name) {
      if (name === "ToolSearch") searches++; else { mark("tool"); tools.push(shortName(name)); }
      open.set(id, { name, at: at() });
    },
    /** @param {string} id @param {string} text @param {boolean} isError */
    toolResult(id, text, isError) {
      const c = open.get(id);
      if (!c) return;
      open.delete(id);
      toolMs += at() - c.at;
      if (!isError && String(c.name).startsWith("mcp__mo__") && /"(?:posted_cards?|updated_cards?)":\s*(?:"[^"]|\[\s*")/.test(text)) mark("card");
    },
    /** The line, once; null when it was already given. @param {string} outcome */
    line(outcome) {
      if (written) return null;
      written = true;
      return `[mo-tour] ceinture=${belt} ${warm ? "chaud" : "froid"} ${outcome} | prêt=${s(first.spawned)} modèle=${s(first.model)} 1er_outil=${s(first.tool)} 1re_carte=${s(first.card)} 1er_texte=${s(first.text)} fin=${s(at())} | appels_modèle=${calls} recherches_outil=${searches} temps_outils=${s(toolMs)} outils=${tools.slice(0, 12).join(",") || "aucun"}`;
    },
  };
}

/** Mo's belt, read from its session key (lib/mo/turn.ts: mo:<board>, mo:<board>:wide…); null for another conversation. @param {string | null} sessionKey */
export function moBeltOf(sessionKey) {
  const m = /^mo:[A-Za-z0-9_-]+(?::([a-z]+))?$/.exec(sessionKey ?? "");
  return m ? m[1] ?? "mo" : null;
}
