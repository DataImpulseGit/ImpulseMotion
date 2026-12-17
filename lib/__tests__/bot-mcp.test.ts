import { describe, expect, it } from "vitest";
import { botMcpName, checkBotMcpUrl, extraMcpPromptBlock, looksReadOnly, BOT_MCP_NAME_RE } from "@/lib/bot-mcp";
import { sanitizeExtraMcp } from "../../server/extra-mcp.mjs";

describe("bot-mcp", () => {
  it("names", () => {
    expect(botMcpName("Zoho CRM")).toBe("client-zoho-crm");
    expect(botMcpName("Éducation  & CRM!")).toBe("client-education-crm");
    expect(botMcpName("!!!")).toBe("client-mcp");
    expect(BOT_MCP_NAME_RE.test(botMcpName("x".repeat(80)))).toBe(true);
  });
  it("urls", () => {
    expect("url" in checkBotMcpUrl("https://abc.zohomcp.eu/mcp/message?key=k")).toBe(true);
    expect("error" in checkBotMcpUrl("http://example.com/mcp")).toBe(true);
    expect("error" in checkBotMcpUrl("https://u:p@example.com/mcp")).toBe(true);
    expect("error" in checkBotMcpUrl("pas une url")).toBe(true);
  });
  it("read-only guess", () => {
    expect(looksReadOnly("ZohoCRM_getRecords")).toBe(true);
    expect(looksReadOnly("ZohoCRM_searchRecords")).toBe(true);
    expect(looksReadOnly("ZohoCRM_createRecords")).toBe(false);
    expect(looksReadOnly("ZohoCRM_updateRecord")).toBe(false);
    expect(looksReadOnly("ZohoCRM_massDeleteRecords")).toBe(false);
    expect(looksReadOnly("get_and_update")).toBe(false);
    expect(looksReadOnly("doSomething")).toBe(false);
    expect(looksReadOnly("doSomething", { readOnlyHint: true })).toBe(true);
    expect(looksReadOnly("getRecords", { readOnlyHint: false })).toBe(false);
  });
  it("prompt block", () => {
    expect(extraMcpPromptBlock([])).toBe("");
    expect(extraMcpPromptBlock([{ name: "client-zoho-crm", description: "CRM", tools: ["a"] }])).toContain("`client-zoho-crm` : CRM");
  });
});

describe("relay sanitizeExtraMcp", () => {
  const ok = { name: "client-zoho-crm", transport: "http", url: "https://x.zohomcp.eu/mcp?key=s", tools: ["ZohoCRM_getRecords"], headers: { Authorization: "Bearer t" } };
  it("keeps a valid entry", () => {
    expect(sanitizeExtraMcp([ok])).toEqual([{ name: "client-zoho-crm", type: "http", url: "https://x.zohomcp.eu/mcp?key=s", headers: { Authorization: "Bearer t" }, tools: ["ZohoCRM_getRecords"] }]);
  });
  it("drops anything unsafe", () => {
    expect(sanitizeExtraMcp("x")).toEqual([]);
    expect(sanitizeExtraMcp([{ ...ok, name: "meta-ads-impulse" }])).toEqual([]);
    expect(sanitizeExtraMcp([{ ...ok, url: "http://x/mcp" }])).toEqual([]);
    expect(sanitizeExtraMcp([{ ...ok, tools: [] }])).toEqual([]);
    expect(sanitizeExtraMcp([{ ...ok, tools: ["*"] }])).toEqual([]);
    expect(sanitizeExtraMcp([ok, ok])).toHaveLength(1);
    expect(sanitizeExtraMcp([{ ...ok, headers: { "Bad Header": "x", Ok: "a\r\nInjected: 1" } }])[0].headers).toEqual({});
    expect(sanitizeExtraMcp([{ ...ok, transport: "sse" }])[0].type).toBe("sse");
  });
});
