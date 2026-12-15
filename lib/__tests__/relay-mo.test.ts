/**
 * Mo on the relay as it runs: a `node server/relay.mjs` on a free port, its
 * state in a temporary folder, a stand-in for the `claude` CLI that records
 * how it was called, and a fake HQ on localhost. Checked here: what Mo is
 * given (its own HQ tools, the index of the skills, never the direct HQ
 * server), and that nothing of it opens outside a Mo conversation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const SECRET = "secret-de-test-pour-mo";
const STUB = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
const after = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const allowed = args.slice(args.indexOf("--allowedTools") + 1); const end = allowed.findIndex((a) => a.startsWith("--"));
fs.appendFileSync(path.join(process.env.STUB_DIR, "calls.jsonl"), JSON.stringify({ system: after("--system-prompt"), mcp: JSON.parse(fs.readFileSync(after("--mcp-config"), "utf8")).mcpServers, allowed: args.includes("--allowedTools") ? (end < 0 ? allowed : allowed.slice(0, end)) : [] }) + "\\n");
const out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
out({ type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 1 } } } });
out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__mo__creatives", input: {} }] } });
out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "x".repeat(600) + JSON.stringify({ posted_card: "k3f9a2" }) }] }] } });
out({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: "ok", usage: { input_tokens: 1, output_tokens: 1 } });
`;

let root = ""; let port = 0; let relay: ChildProcess | null = null; let logs = "";
const hqCalls: string[] = [];
const hq = http.createServer((req, res) => {
  let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => {
    const m = JSON.parse(raw);
    const reply = (result: unknown) => { res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result })); };
    if (m.method === "tools/call") {
      hqCalls.push(m.params.name);
      return reply({ content: [{ type: "text", text: m.params.name === "hq_skill_list" ? JSON.stringify([{ skillUid: "skl_A", slug: "cr-monthly", description: "Compte rendu du monthly." }]) : m.params.name === "hq_skill_get" ? JSON.stringify({ instructionText: "# La méthode", currentContentHash: "h" }) : "[]" }] });
    }
    if (m.method === "tools/list") return reply({ tools: [{ name: "hq_knowledge_capture", inputSchema: { type: "object", properties: { company: { type: "string" }, title: { type: "string" } }, required: ["title"], additionalProperties: false } }] });
    if (m.method === "notifications/initialized") { res.writeHead(202); return res.end(); }
    reply({});
  });
});
const headers = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
const post = (p: string, body: unknown, h: Record<string, string> = headers) => fetch(`http://127.0.0.1:${port}${p}`, { method: "POST", headers: h, body: JSON.stringify(body) });
const calls = () => fs.readFileSync(path.join(root, "stub", "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { system: string; mcp: Record<string, { alwaysLoad?: boolean; env?: Record<string, string> }>; allowed: string[] });
async function turn(body: Record<string, unknown>) { await (await post("/api/chat", { messages: [{ role: "user", content: "bonjour" }], systemPrompt: "FIXE\n__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__\nPERSONNE", ...body })).text(); return calls().at(-1)!; }
const mo = { userId: "user_abcdef", boardId: "board0000001" };

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-mo-"));
  for (const d of ["bin", "home", "state", "stub"]) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, "bin", "claude"), STUB, { mode: 0o755 });
  await new Promise<void>((r) => hq.listen(0, "127.0.0.1", r));
  fs.writeFileSync(path.join(root, "hq-oauth.json"), JSON.stringify({ access_token: "jeton-de-test", refresh_token: "r", client_id: "c", token_endpoint: "http://127.0.0.1:9/token", expires_at: Date.now() + 24 * 3600_000 }));
  port = await new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); }); });
  relay = spawn(process.execPath, [path.resolve(__dirname, "../../server/relay.mjs")], {
    env: {
      NODE_ENV: "test", PATH: path.join(root, "bin"), HOME: path.join(root, "home"), RELAY_PORT: String(port), RELAY_SHARED_SECRET: SECRET, RELAY_CLAUDE_CWD: path.join(root, "state"),
      MAX_ACCOUNTS_FILE: path.join(root, "accounts.json"), QUOTA_STATE_FILE: path.join(root, "quota.json"), HQ_OAUTH_FILE: path.join(root, "hq-oauth.json"),
      HQ_MCP_URL: `http://127.0.0.1:${(hq.address() as AddressInfo).port}/mcp`, RELAY_APP_URL: "https://app.test", MO_PERSISTENT: "0", STUB_DIR: path.join(root, "stub"),
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  relay.stdout?.on("data", (c) => { logs += c; }); relay.stderr?.on("data", (c) => { logs += c; });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return; } catch { /* not up */ } await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`relay non démarré : ${logs.slice(-500)}`);
}, 20_000);
afterAll(async () => {
  if (relay && relay.exitCode === null) await new Promise<void>((r) => { relay!.once("exit", () => r()); relay!.kill("SIGTERM"); });
  hq.close(); if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe("relay — HQ de Mo", () => {
  it("sert un skill à Mo, et ferme tout le reste", async () => {
    const ask = async (body: unknown, h?: Record<string, string>) => { const r = await post("/api/hq/mo", body, h); return { status: r.status, json: await r.json() as { result?: unknown; error?: string } }; };
    expect((await ask({ op: "skill", ...mo, input: { name: "cr-monthly" } }, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await ask({ op: "skill", input: { name: "cr-monthly" } })).status).toBe(403);
    expect((await ask({ op: "constructor", ...mo })).status).toBe(400);
    const ok = await ask({ op: "skill", ...mo, input: { name: "cr-monthly" } });
    expect(ok.status).toBe(200);
    expect(ok.json.result).toContain("# La méthode");
    const before = hqCalls.length;
    for (const [op, tool] of [["read", "hq_secrets_list"], ["read", "hq_messages_inbox"], ["write", "hq_files_delete"], ["check", "hq_deploy_site"], ["write", "outil_de_demain"]]) expect((await ask({ op, ...mo, input: { tool, args: {} } })).status, tool).toBe(422);
    expect(hqCalls.length).toBe(before);
    expect((await ask({ op: "check", ...mo, input: { tool: "hq_knowledge_capture", args: { title: "x" } } })).json.result).toEqual({ tool: "hq_knowledge_capture", args: { title: "x", company: "impulse-analytics" } });
    expect(hqCalls).not.toContain("hq_knowledge_capture");
  });

  it("Mo : ses outils chargés d'entrée, l'index au-dessus de la frontière, jamais le serveur HQ direct", async () => {
    const c = await turn({ sessionKey: "mo:board0000001", mo, allowedServers: ["mo", "hq"], hqGuidance: "caller" });
    expect(Object.keys(c.mcp)).toEqual(["mo"]);
    expect(c.mcp.mo.alwaysLoad).toBe(true);
    expect(c.mcp.mo.env?.MO_HQ_URL).toBe(`http://127.0.0.1:${port}/api/hq/mo`);
    expect(c.allowed.filter((t) => t.includes("hq"))).toEqual([]);
    const [fixed, personal] = c.system.split("__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__");
    expect(fixed).toContain("- cr-monthly : Compte rendu du monthly.");
    expect(personal).toContain("PERSONNE"); expect(personal).not.toContain("cr-monthly");
    expect(logs).toMatch(/\[mo-tour\] ceinture=mo froid ok \| .*1re_carte=\d.*appels_modèle=1 .*outils=mo__creatives/);
  });

  it("un bot client, ou une autre conversation, n'a ni les outils ni l'index", async () => {
    for (const body of [
      { sessionKey: "mo:board0000001", mo, clientBot: true, allowedServers: ["mo", "hq"] },
      { sessionKey: "mo:board0000001", mo, provider: "bedrock", allowedServers: ["mo", "hq"] },
      { sessionKey: "bot:abcdef", mo, allowedServers: ["mo"] },
      { mo, allowedServers: ["mo"] },
      { sessionKey: "mo:board0000001", allowedServers: ["mo", "hq"] },
    ]) {
      const c = await turn(body);
      expect(Object.keys(c.mcp), JSON.stringify(body)).toEqual([]);
      expect(c.system).not.toContain("cr-monthly");
      expect(c.allowed.filter((t) => /mo__|hq/.test(t))).toEqual([]);
    }
  });

  it("Google Workspace : le partage est fermé dans toute conversation de Mo, inchangé ailleurs", async () => {
    const flag = async (body: Record<string, unknown>) => { const c = await turn(body); expect(Object.keys(c.mcp)).toContain("gws"); return c.mcp.gws.env?.GWS_NO_SHARING; };
    expect(await flag({ sessionKey: "mo:board0000001:wide", mo, allowedServers: ["mo", "gws"] })).toBe("1");
    // Le contexte de Mo manque ou ne vaut rien : ses outils sont retirés, la règle reste.
    expect(await flag({ sessionKey: "mo:board0000001:wide", allowedServers: ["mo", "gws"] })).toBe("1");
    expect(await flag({ sessionKey: "autre:abcdef", mo, allowedServers: ["mo", "gws"] })).toBe("1");
    expect(await flag({ sessionKey: "console:abcdef", allowedServers: ["gws"] })).toBeUndefined();
  });

  it("la console de l'équipe garde son HQ", async () => {
    const c = await turn({ sessionKey: "console:abcdef", allowedServers: ["hq"] });
    expect(Object.keys(c.mcp)).toEqual(["hq"]);
    expect(c.allowed).toContain("mcp__hq__hq_skill_get");
  });
});
