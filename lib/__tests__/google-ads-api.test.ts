import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googleAdsDirectConfigured, googleAdsSearch, resetGoogleAdsTokenCache } from "@/lib/google-ads-api";
import { relayDirectTool } from "@/lib/relay-tool";
import { extractRows } from "@/lib/dashboard-widgets";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const ENV = ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_REFRESH_TOKEN", "GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_DIRECT", "GOOGLE_ADS_LOGIN_CUSTOMER_ID"] as const;
const saved: Record<string, string | undefined> = {};
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const gaql = (customer: string, query: string) => ({ input: JSON.stringify({ customer_id: customer, gaql_query: query }) });

beforeEach(() => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, { GOOGLE_ADS_CLIENT_ID: "cid", GOOGLE_ADS_CLIENT_SECRET: "sec", GOOGLE_ADS_REFRESH_TOKEN: "ref", GOOGLE_ADS_DEVELOPER_TOKEN: "dev" });
  resetGoogleAdsTokenCache();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe("Google Ads en direct", () => {
  it("n'est actif qu'avec les quatre identifiants, et se coupe par GOOGLE_ADS_DIRECT=0", () => {
    expect(googleAdsDirectConfigured()).toBe(true);
    process.env.GOOGLE_ADS_DIRECT = "0";
    expect(googleAdsDirectConfigured()).toBe(false);
    delete process.env.GOOGLE_ADS_DIRECT;
    delete process.env.GOOGLE_ADS_REFRESH_TOKEN;
    expect(googleAdsDirectConfigured()).toBe(false);
  });

  it("lit par searchStream sous le compte de tête, garde le jeton d'un appel à l'autre, rend les pages comme le relay", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ access_token: "tok", expires_in: 3600 }))
      .mockResolvedValueOnce(json([{ results: [{ campaign: { id: "1" }, metrics: { costMicros: "5000000" } }], fieldMask: "x" }, { results: [{ campaign: { id: "2" } }] }]))
      .mockResolvedValueOnce(json([{ fieldMask: "x", requestId: "r" }]));
    const pages = await googleAdsSearch("973-316-6788", "SELECT campaign.id FROM campaign");
    expect(extractRows(pages).map((r) => (r.campaign as { id: string }).id)).toEqual(["1", "2"]);
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://googleads.googleapis.com/v25/customers/9733166788/googleAds:searchStream");
    expect(init.headers).toMatchObject({ authorization: "Bearer tok", "developer-token": "dev", "login-customer-id": "7311173397" });
    // Second read: no new token, and a period without any row is an empty list (not a phantom row).
    expect(extractRows(await googleAdsSearch("9733166788", "SELECT campaign.id FROM campaign"))).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refuse tout ce qui n'est pas une lecture", async () => {
    await expect(googleAdsSearch("9733166788", "UPDATE campaign SET x")).rejects.toThrow(/SELECT/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dit la raison de Google sans rien répéter d'autre", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "tok" }))
      .mockResolvedValueOnce(json([{ error: { status: "PERMISSION_DENIED", details: [{ errors: [{ errorCode: { authorizationError: "USER_PERMISSION_DENIED" }, message: "User doesn't have permission" }] }] } }], 403));
    await expect(googleAdsSearch("6123576469", "SELECT customer.id FROM customer")).rejects.toThrow(/PERMISSION_DENIED \(USER_PERMISSION_DENIED\)/);
  });
});

describe("relayDirectTool et Google Ads", () => {
  it("passe d'abord en direct, sans toucher au relay", async () => {
    fetchMock.mockResolvedValueOnce(json({ access_token: "tok" })).mockResolvedValueOnce(json([{ results: [{ metrics: { clicks: "3" } }] }]));
    const out = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", gaql("9733166788", "SELECT metrics.clicks FROM customer"));
    expect(extractRows(out)).toEqual([{ metrics: { clicks: "3" } }]);
    expect(fetchMock.mock.calls.every(([u]) => !String(u).includes("/api/tool"))).toBe(true);
  });

  it("retombe sur le relay quand le direct est refusé (compte lisible par l'autre identité)", async () => {
    fetchMock.mockImplementation(async (u: string) => {
      if (u.includes("oauth2")) return json({ access_token: "tok" });
      if (u.includes("googleads.googleapis.com")) return json([{ error: { status: "PERMISSION_DENIED" } }], 403);
      return json({ result: [{ metrics: { clicks: "9" } }] });
    });
    const out = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", gaql("6123576469", "SELECT metrics.clicks FROM customer"));
    expect(extractRows(out)).toEqual([{ metrics: { clicks: "9" } }]);
  });

  it("les autres outils, et Google sans identifiants, ne passent que par le relay", async () => {
    fetchMock.mockImplementation(async () => json({ result: "ok" }));
    expect(await relayDirectTool("mcp-google-ads.List_Customers", {})).toBe("ok");
    delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    expect(await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", gaql("9733166788", "SELECT metrics.clicks FROM customer"))).toBe("ok");
    expect(fetchMock.mock.calls.every(([u]) => String(u).includes("/api/tool"))).toBe(true);
  });
});
