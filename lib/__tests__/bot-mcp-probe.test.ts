import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { probeBotMcp } from "@/lib/bot-mcp";

// A fake client CRM on localhost: the probe lists its tools and guesses which only read.
let server: http.Server;
let url = "";
beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer secret") { res.writeHead(401).end(); return; }
    const mcp = new McpServer({ name: "crm", version: "1.0.0" });
    mcp.tool("ZohoCRM_getRecords", "Lit des fiches", async () => ({ content: [{ type: "text", text: "[]" }] }));
    mcp.tool("ZohoCRM_createRecords", "Crée des fiches", async () => ({ content: [{ type: "text", text: "ok" }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { void transport.close(); void mcp.close(); });
    await mcp.connect(transport);
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { void transport.handleRequest(req, res, body ? JSON.parse(body) : undefined); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(() => { server.close(); });

describe("probeBotMcp", () => {
  it("lists the tools over streamable HTTP with the auth header", async () => {
    const out = await probeBotMcp(url, "Authorization", "Bearer secret", 5000);
    expect("tools" in out && out.transport).toBe("http");
    if (!("tools" in out)) return;
    expect(out.tools.map((t) => [t.name, t.readOnly])).toEqual([["ZohoCRM_getRecords", true], ["ZohoCRM_createRecords", false]]);
  });
  it("reports a refused key without the address", async () => {
    const out = await probeBotMcp(`${url}?key=TOPSECRET`, null, null, 5000);
    expect("error" in out).toBe(true);
    if ("error" in out) expect(out.error).not.toContain("TOPSECRET");
  });
});
