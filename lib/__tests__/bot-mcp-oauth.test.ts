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
