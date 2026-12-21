import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { relayExtraMcpOf } from "@/lib/bot-mcp";
import { looksLikeOAuthRequired } from "@/lib/bot-mcp-oauth";
import { encryptSecret } from "@/lib/secrets";

let saved: string | undefined;
beforeEach(() => { saved = process.env.SOURCE_SECRETS_KEY; process.env.SOURCE_SECRETS_KEY = crypto.randomBytes(32).toString("base64"); });
afterEach(() => { if (saved === undefined) delete process.env.SOURCE_SECRETS_KEY; else process.env.SOURCE_SECRETS_KEY = saved; });

const row = (extra: Record<string, unknown> = {}) => ({
  name: "client-zoho-crm", description: "CRM", urlEnc: encryptSecret("https://x.zohomcp.eu/mcp/k/message"), transport: "http",
  headerName: null, headerValueEnc: null, enabled: true, allowedToolsJson: JSON.stringify(["getRecords"]), ...extra,
});

describe("bot-mcp oauth", () => {
  it("spots a server asking for OAuth", () => {
    expect(looksLikeOAuthRequired("Connexion impossible : Streamable HTTP error: Error POSTing to endpoint: Authentication required")).toBe(true);
    expect(looksLikeOAuthRequired("Connexion impossible : délai dépassé")).toBe(false);
    expect(looksLikeOAuthRequired(null)).toBe(false);
  });
  it("sends the bearer of a connected server", () => {
    const [s] = relayExtraMcpOf([row({ oauthEnc: "x", oauthBearer: "tok" })]);
    expect(s.headers).toEqual({ Authorization: "Bearer tok" });
  });
  it("does not mount an OAuth server without a valid token", () => {
    expect(relayExtraMcpOf([row({ oauthEnc: "x", oauthBearer: null })])).toEqual([]);
  });
  it("leaves plain servers as they were", () => {
    const [s] = relayExtraMcpOf([row()]);
    expect(s.headers).toBeUndefined();
    expect(s.url).toBe("https://x.zohomcp.eu/mcp/k/message");
  });
});

import { staffMcpName, staffExtraMcpPromptBlock, withStaffExtraMcp } from "@/lib/bot-mcp-staff";
import { BOT_MCP_NAME_RE, type RelayExtraMcp } from "@/lib/bot-mcp";

describe("bot-mcp staff", () => {
  it("names a client's server after the client, unique and valid", () => {
    const taken = new Set<string>();
    expect(staffMcpName("Vocation CRPE", "client-zoho-crm", taken)).toBe("client-vocation-crpe-zoho-crm");
    const again = staffMcpName("Vocation CRPE", "client-zoho-crm", taken);
    expect(again).not.toBe("client-vocation-crpe-zoho-crm");
    const long = staffMcpName("Un nom de client vraiment très très long", "client-hubspot-crm-principal", taken);
    for (const n of [again, long]) expect(BOT_MCP_NAME_RE.test(n)).toBe(true);
  });
  it("adds servers and the prompt lines to a staff body", () => {
    const servers = [{ name: "client-vocation-crpe-zoho-crm", transport: "http" as const, url: "https://x", tools: ["getRecords"], clientName: "Vocation CRPE" }];
    const start: { systemPrompt?: string; extraMcp?: RelayExtraMcp[] } = { systemPrompt: "base" };
    const out = withStaffExtraMcp(start, servers);
    expect(out.extraMcp).toEqual([{ name: "client-vocation-crpe-zoho-crm", transport: "http", url: "https://x", tools: ["getRecords"] }]);
    expect(out.systemPrompt).toContain("Vocation CRPE");
    expect(withStaffExtraMcp({ systemPrompt: "base" }, [])).toEqual({ systemPrompt: "base" });
    expect(staffExtraMcpPromptBlock([])).toBe("");
  });
});
