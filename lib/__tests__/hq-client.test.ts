/**
 * The relay's HTTP client to HQ (server/hq-client.mjs) and its token holder
 * (server/hq-oauth.mjs), against a local HTTP server: never the real one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-client-"));
const file = path.join(dir, "hq-oauth.json");
const seen: Array<{ method: string; sid: string | null; auth: string | null; name?: string }> = [];
let refreshes = 0;
let refreshAnswer: { status: number; body: unknown } = { status: 400, body: { error: "invalid_grant" } };
let lostSession = false;
let failTool = false;
let base = "";
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    if (req.url === "/token") { refreshes++; res.writeHead(refreshAnswer.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(refreshAnswer.body)); return; }
    const m = JSON.parse(raw);
    const sid = (req.headers["mcp-session-id"] as string) ?? null;
    seen.push({ method: m.method, sid, auth: req.headers.authorization ?? null, name: m.params?.name });
    if (m.method === "initialize") { res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": `s${seen.filter((x) => x.method === "initialize").length}` }); res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })); return; }
    if (m.method === "notifications/initialized") { res.writeHead(202); res.end(); return; }
    if (lostSession) { lostSession = false; res.writeHead(404); res.end("session not found"); return; }
    if (failTool) { res.writeHead(500); res.end("boum"); return; }
    if (m.method === "tools/list") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.params.cursor ? { tools: [{ name: "b" }] } : { tools: [{ name: "a" }], nextCursor: "p2" } })); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" }] } })}\n\n`);
  });
});
const writeToken = (t: Record<string, unknown>) => fs.writeFileSync(file, JSON.stringify({ client_id: "c", token_endpoint: `${base}/token`, access_token: "A1", refresh_token: "R1", expires_at: Date.now() + 3600_000, ...t }));
const load = async () => { vi.resetModules(); return { oauth: await import("../../server/hq-oauth.mjs"), client: await import("../../server/hq-client.mjs") }; };

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.HQ_OAUTH_FILE = file;
  process.env.HQ_MCP_URL = `${base}/mcp`;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.HQ_OAUTH_FILE; delete process.env.HQ_MCP_URL; });
beforeEach(() => { seen.length = 0; refreshes = 0; lostSession = false; failTool = false; refreshAnswer = { status: 400, body: { error: "invalid_grant" } }; });

describe("client HQ", () => {
  it("garde la session ouverte : un aller-retour par appel après le premier", async () => {
    writeToken({});
    const { client } = await load();
    expect(await Promise.all([client.hqToolCall("x", {}), client.hqToolCall("y", {})])).toEqual(["ok", "ok"]);
    await client.hqToolCall("z", {});
    expect(seen.filter((s) => s.method === "initialize")).toHaveLength(1);
    expect(seen.filter((s) => s.method === "tools/call").map((s) => s.sid)).toEqual(["s1", "s1", "s1"]);
  });
  it("rouvre une session perdue, mais ne rejoue pas un appel en échec", async () => {
    writeToken({});
    const { client } = await load();
    await client.hqToolCall("x", {});
    lostSession = true;
    expect(await client.hqToolCall("y", {})).toBe("ok");
    expect(seen.at(-1)).toMatchObject({ method: "tools/call", sid: "s2" });
    seen.length = 0; failTool = true;
    await expect(client.hqToolCall("hq_knowledge_capture", {})).rejects.toThrow(/HQ 500/);
    expect(seen.filter((s) => s.method === "tools/call")).toHaveLength(1);
  });
  it("lit toutes les pages de tools/list", async () => {
    writeToken({});
    const { client } = await load();
    expect((await client.hqListTools()).map((t: { name: string }) => t.name)).toEqual(["a", "b"]);
  });
});

describe("jeton HQ", () => {
  it("un refus définitif n'est demandé qu'une fois, puis un nouveau fichier est repris sans redémarrer", async () => {
    writeToken({ expires_at: Date.now() - 1000 });
    const { oauth } = await load();
    expect(await oauth.getAccessToken()).toBeNull();
    expect(await oauth.getAccessToken()).toBeNull();
    expect(refreshes).toBe(1);
    expect(oauth.needsSignIn()).toBe(true);
    writeToken({ access_token: "A2", refresh_token: "R2" });
    expect(await oauth.getAccessToken()).toBe("A2");
    expect(oauth.needsSignIn()).toBe(false);
    expect(refreshes).toBe(1);
  });
  it("renouvelle près de l'échéance et garde l'ancien jeton valable si HQ est en panne", async () => {
    writeToken({ expires_at: Date.now() + 60_000 });
    refreshAnswer = { status: 503, body: {} };
    const a = await load();
    expect(await a.oauth.getAccessToken()).toBe("A1");
    expect(await a.oauth.getAccessToken()).toBe("A1");
    expect(refreshes).toBe(1); // waits a minute before asking again
    expect(a.oauth.needsSignIn()).toBe(false);
    refreshAnswer = { status: 200, body: { access_token: "A3", refresh_token: "R3", expires_in: 3600 } };
    const b = await load();
    expect(await b.oauth.getAccessToken()).toBe("A3");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ access_token: "A3", refresh_token: "R3" });
  });
});
