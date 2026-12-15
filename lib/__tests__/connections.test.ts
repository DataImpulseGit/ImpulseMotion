import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnections, redact, troubleLines, HQ_REDIRECT } from "../../server/connections.mjs";
import { isOwner } from "@/lib/owner";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

function setup(over: { mcp?: number; token?: unknown } = {}) {
  const adopt = vi.fn();
  const reset = vi.fn();
  const clock = { t: 1_000_000 };
  const calls: Array<{ url: string; body: string }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: String(init?.body ?? "") });
    if (url.endsWith("/register")) return json({ client_id: "dcr_1" }, 201);
    if (url.endsWith("/token")) return json(over.token ?? { access_token: "AT-secret", refresh_token: "RT-secret", expires_in: 3600 });
    return json({}, over.mcp ?? 200);
  });
  const c = createConnections({
    hqOauth: { getAccessToken: async () => null, adopt },
    gwsAuth: { source: () => "hq", reset, getAccessToken: async () => { throw new Error("aucun jeton HQ valide"); } },
    mcpServers: () => [{ id: "meta", name: "Meta", what: "", url: "https://n8n.test/sse", type: "sse" }],
    claudeLogins: () => [{ id: "host", label: "serveur", ok: false, reason: "expiré" }],
    fetchImpl: fetchImpl as unknown as typeof fetch, now: () => clock.t, readJournal: async () => "",
  });
  return { c, adopt, reset, clock, calls };
}

describe("reconnexion HQ", () => {
  it("envoie vers HQ avec un défi PKCE, le retour fixe, et jamais le vérificateur", async () => {
    const { c } = setup();
    const { url, state } = await c.startHq();
    const u = new URL(url);
    expect(u.origin).toBe("https://hq-mcp.hq.computer");
    expect(u.searchParams.get("redirect_uri")).toBe(HQ_REDIRECT);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("state")).toBe(state);
    expect(url).not.toContain("verifier");
  });
  it("enregistre la connexion, débloque Google, et ne renvoie aucun jeton", async () => {
    const { c, adopt, reset } = setup();
    const { state } = await c.startHq();
    const out = await c.finishHq({ state, code: "abc" });
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ access_token: "AT-secret", refresh_token: "RT-secret", client_id: "dcr_1", expires_at: 1_000_000 + 3_600_000 }));
    expect(reset).toHaveBeenCalled();
    expect(JSON.stringify(out)).not.toContain("secret");
  });
  it("refuse un état inconnu, rejoué ou expiré sans rien échanger", async () => {
    const { c, adopt, clock, calls } = setup();
    await expect(c.finishHq({ state: "inconnu", code: "abc" })).rejects.toThrow(/expiré/);
    const a = await c.startHq();
    await c.finishHq({ state: a.state, code: "abc" });
    await expect(c.finishHq({ state: a.state, code: "abc" })).rejects.toThrow(/expiré/);
    const b = await c.startHq();
    clock.t += 11 * 60_000;
    await expect(c.finishHq({ state: b.state, code: "abc" })).rejects.toThrow(/expiré/);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(calls.filter((x) => x.url.endsWith("/token"))).toHaveLength(1);
  });
  it("garde l'ancienne connexion si HQ ne répond pas avec la nouvelle, ou sans jeton durable", async () => {
    for (const over of [{ mcp: 401 }, { token: { access_token: "AT" } }]) {
      const { c, adopt } = setup(over);
      const { state } = await c.startHq();
      await expect(c.finishHq({ state, code: "abc" })).rejects.toThrow(/gardée/);
      expect(adopt).not.toHaveBeenCalled();
    }
  });
});

describe("état et journal", () => {
  it("dit ce qui est en panne et que Google dépend de HQ", async () => {
    const { c } = setup();
    const { connections } = await c.status();
    const by = Object.fromEntries(connections.map((x: { id: string }) => [x.id, x]));
    expect(by.hq).toMatchObject({ ok: false, reconnect: true });
    expect(by.google.hint).toMatch(/reconnectez HQ/);
    expect(by.meta.ok).toBe(true);
    expect(by["claude:host"].ok).toBe(false);
  });
  it("masque les secrets et ne garde que les lignes d'erreur du relais", () => {
    const long = "a".repeat(40);
    expect(redact(`Bearer xyz token=abcdefgh postgres://u:p@h/db ${long}`)).not.toMatch(/xyz|abcdefgh|u:p@|a{32}/);
    const lines = troubleLines(`x [hq-oauth] renouvellement impossible: refresh 400\nx [chat] MCP: hq\nx [chat] message d'un client sans balise d'incident\ntoken=${long} error`);
    expect(lines).toEqual(["x [hq-oauth] renouvellement impossible: refresh 400"]);
  });
});

describe("page du propriétaire", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("seul le propriétaire, et seulement s'il est vraiment admin", () => {
    vi.stubEnv("OWNER_EMAILS", "");
    expect(isOwner({ baseRole: "admin", user: { email: "Melvin@impulse-analytics.com" } })).toBe(true);
    expect(isOwner({ baseRole: "admin", user: { email: "vincent@impulse-analytics.com" } })).toBe(false);
    expect(isOwner({ baseRole: "consultant", user: { email: "melvin@impulse-analytics.com" } })).toBe(false);
    expect(isOwner(null)).toBe(false);
  });
});
