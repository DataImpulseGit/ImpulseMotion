/**
 * Google Ads read straight from Google (searchStream), without the relay and
 * n8n hop. Read-only: a GAQL SELECT and nothing else — writes keep their own
 * guarded path (lib/pilot/google.ts).
 *
 * Active when the four credentials are in the environment:
 *   GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_REFRESH_TOKEN, GOOGLE_ADS_DEVELOPER_TOKEN
 *   GOOGLE_ADS_LOGIN_CUSTOMER_ID — the agency's manager account (default below)
 *   GOOGLE_ADS_DIRECT=0          — switch it off without removing the credentials
 * lib/relay-tool.ts tries it first and falls back to the relay on any failure,
 * so an account this identity cannot read keeps working as before.
 */

const API_VERSION = "v25";
const DEFAULT_LOGIN_CUSTOMER_ID = "7311173397";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

interface Credentials { clientId: string; clientSecret: string; refreshToken: string; developerToken: string; loginCustomerId: string }

function credentials(): Credentials | null {
  const e = process.env;
  if (e.GOOGLE_ADS_DIRECT === "0") return null;
  const clientId = e.GOOGLE_ADS_CLIENT_ID?.trim();
  const clientSecret = e.GOOGLE_ADS_CLIENT_SECRET?.trim();
  const refreshToken = e.GOOGLE_ADS_REFRESH_TOKEN?.trim();
  const developerToken = e.GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken || !developerToken) return null;
  return { clientId, clientSecret, refreshToken, developerToken, loginCustomerId: (e.GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? DEFAULT_LOGIN_CUSTOMER_ID).replace(/\D/g, "") || DEFAULT_LOGIN_CUSTOMER_ID };
}

export const googleAdsDirectConfigured = (): boolean => credentials() !== null;

let cachedToken: { value: string; expiresAt: number } | null = null;
let refreshing: Promise<string> | null = null;

async function accessToken(c: Credentials, timeoutMs: number): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  refreshing ??= (async () => {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }),
      signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    // Never echo the response: it may carry credentials.
    if (!res.ok || !body.access_token) throw new Error(`Google Ads direct : jeton refusé (${body.error ?? res.status})`);
    cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** For tests. */
export function resetGoogleAdsTokenCache(): void { cachedToken = null; refreshing = null; }

/** Google's own reason, short: « PERMISSION_DENIED (USER_PERMISSION_DENIED) ». */
function googleError(payload: unknown, status: number): string {
  const first = Array.isArray(payload) ? payload[0] : payload;
  const err = first && typeof first === "object" ? (first as { error?: { status?: string; message?: string; details?: Array<{ errors?: Array<{ errorCode?: Record<string, string>; message?: string }> }> } }).error : undefined;
  const detail = err?.details?.[0]?.errors?.[0];
  const code = detail?.errorCode ? Object.values(detail.errorCode)[0] : null;
  return [err?.status ?? `HTTP ${status}`, code ? `(${code})` : "", detail?.message ?? err?.message ?? ""].filter(Boolean).join(" ").slice(0, 300);
}

/**
 * Runs one GAQL SELECT on a customer and returns Google's pages
 * (`[{ results: [...] }, …]`, `[]` when nothing matches) — the shape the
 * relay's GAQL tool answers with, so callers read both the same way.
 */
export async function googleAdsSearch(customerId: string, query: string, timeoutMs = 30_000): Promise<Array<{ results: Array<Record<string, unknown>> }>> {
  const c = credentials();
  if (!c) throw new Error("Google Ads direct : identifiants absents");
  const customer = String(customerId).replace(/\D/g, "");
  if (!/^\d{6,12}$/.test(customer)) throw new Error("Google Ads direct : identifiant de compte invalide");
  if (!/^\s*SELECT\s/i.test(query)) throw new Error("Google Ads direct : seules les lectures (SELECT) sont permises");
  const started = Date.now();
  const token = await accessToken(c, timeoutMs);
  const res = await fetch(`https://googleads.googleapis.com/${API_VERSION}/customers/${customer}/googleAds:searchStream`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "developer-token": c.developerToken, "login-customer-id": c.loginCustomerId, "content-type": "application/json" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(Math.max(1_000, timeoutMs - (Date.now() - started))),
  });
  const payload: unknown = await res.json().catch(() => null);
  if (res.status === 401) cachedToken = null;
  if (!res.ok) throw new Error(`Google Ads direct : ${googleError(payload, res.status)}`);
  if (!Array.isArray(payload)) throw new Error("Google Ads direct : réponse de forme inattendue");
  const pages: Array<{ results: Array<Record<string, unknown>> }> = [];
  for (const page of payload) {
    const results = page && typeof page === "object" ? (page as { results?: unknown }).results : undefined;
    if (Array.isArray(results) && results.length) pages.push({ results: results as Array<Record<string, unknown>> });
  }
  return pages;
}
