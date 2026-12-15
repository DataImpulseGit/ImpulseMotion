/** Server-side calls to the relay's /api/connections (server/connections.mjs). Never retried on a sign-in step: a code is good once. */
import { RELAY_URLS } from "@/lib/relay-server";
import { relayHeaders } from "@/lib/relay-headers";

export const HQ_STATE_COOKIE = "im_hq_state";
/** HQ sends the browser back to this host, where the session and the state cookie must be. */
export const CONNECTIONS_ORIGIN = "https://impulsemotion.ai";

export interface Connection { id: string; name: string; what: string; ok: boolean; detail: string; hint?: string; reconnect: boolean; ms?: number }
export interface ConnectionsStatus { checkedAt: string; connections: Connection[] }

export async function relayConnections<T>(path: string, body?: unknown): Promise<{ ok: true; json: T } | { ok: false; error: string; status: number }> {
  for (const url of RELAY_URLS) {
    // The first reachable relay answers; only a relay that is not there is skipped.
    try {
      const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) });
      if (!health.ok) continue;
    } catch { continue; }
    try {
      const res = await fetch(`${url}/api/connections${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: relayHeaders(),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: "no-store",
        signal: AbortSignal.timeout(50_000),
      });
      const json = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) return { ok: false, error: json.error ?? `Le relais a répondu ${res.status}.`, status: res.status };
      return { ok: true, json };
    } catch { return { ok: false, error: "Le relais n'a pas répondu à temps.", status: 504 }; }
  }
  return { ok: false, error: "Le relais est injoignable.", status: 502 };
}
