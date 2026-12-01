/**
 * Server-side helper to call a single MCP tool through the relay's /api/tool
 * endpoint. Bypasses the AI loop, so it's fast (~1-2s) when you just want
 * raw structured data from Google Ads or another MCP server.
 */

import { relayHeaders } from "@/lib/relay-headers";
import { RELAY_URLS } from "@/lib/relay-server";
import { googleAdsDirectConfigured, googleAdsSearch } from "@/lib/google-ads-api";

const GAQL_TOOL = "mcp-google-ads.Custom_GAQL_Query";

/** `{ input: '{"customer_id":"…","gaql_query":"SELECT …"}' }` → what a direct read needs; null when it is anything else. */
function gaqlInput(input: Record<string, unknown>): { customerId: string; query: string } | null {
  try {
    const parsed = typeof input.input === "string" ? (JSON.parse(input.input) as Record<string, unknown>) : null;
    const customerId = parsed && (typeof parsed.customer_id === "string" || typeof parsed.customer_id === "number") ? String(parsed.customer_id) : "";
    const query = parsed && typeof parsed.gaql_query === "string" ? parsed.gaql_query : "";
    return customerId && query ? { customerId, query } : null;
  } catch { return null; }
}

export async function relayDirectTool(
  tool: string,
  input: Record<string, unknown>,
  timeoutMs = 15000,
): Promise<unknown> {
  // Google Ads reads go straight to Google when its credentials are here
  // (~0.5 s instead of the relay + n8n hop). Any failure — an account this
  // identity cannot read, Google down — falls back to the relay as before.
  if (tool === GAQL_TOOL && googleAdsDirectConfigured()) {
    const direct = gaqlInput(input);
    if (direct) {
      try { return await googleAdsSearch(direct.customerId, direct.query, timeoutMs); }
      catch { /* fall through to the relay */ }
    }
  }
  let lastError: Error | null = null;
  // Two passes over the relay URLs: MCP backends fail transiently and the
  // relay already retries once internally, so one extra client-side round
  // absorbs the remaining blips instead of surfacing a widget error.
  for (const url of [...RELAY_URLS, ...RELAY_URLS.filter((u) => !u.includes("localhost"))]) {
    const isLocalhost = url.includes("localhost");
    const actualTimeout = isLocalhost ? Math.min(timeoutMs, 2000) : timeoutMs;
    try {
      const res = await fetch(`${url}/api/tool`, {
        method: "POST",
        headers: relayHeaders(),
        body: JSON.stringify({ tool, input, timeoutMs }),
        signal: AbortSignal.timeout(actualTimeout),
      });
      if (!res.ok) {
        lastError = new Error(`Relay ${url} /api/tool ${res.status}`);
        continue;
      }
      const json = (await res.json()) as { result?: unknown; error?: string };
      if (json.error) {
        lastError = new Error(json.error);
        continue;
      }
      return json.result;
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastError ?? new Error("Relay unreachable");
}
