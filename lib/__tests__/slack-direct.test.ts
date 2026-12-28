/** Private Slack messages sent by the app itself (SLACK_BOT_TOKEN), without n8n. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { SlackDmError, dmConfigured, lookupSlackUser, sendSlackDm } from "@/lib/client-alerts/slack-dm";

const TOKEN = "xoxb-jeton-de-test";
const MEMBER = "U01MELVIN99";
type Answer = Response | Error;
interface Sent { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }
let sent: Sent[] = [];
let answers: Record<string, () => Answer> = {};

const ok = (json: Record<string, unknown>) => () => Response.json({ ok: true, ...json });
const refuses = (error: string, extra: Record<string, unknown> = {}, status = 200) => () => Response.json({ ok: false, error, ...extra }, { status });
const methods = () => sent.map((s) => new URL(s.url).pathname.replace("/api/", ""));
const failure = async (p: Promise<unknown>): Promise<SlackDmError> => {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(SlackDmError);
  return e as SlackDmError;
};

beforeEach(() => {
  sent = [];
  answers = {
    "users.lookupByEmail": ok({ user: { id: MEMBER, name: "melvin", real_name: "Melvin" } }),
    "conversations.open": ok({ channel: { id: "D0123456789" } }),
    "chat.postMessage": ok({ ts: "1.2" }),
  };
  vi.stubEnv("SLACK_BOT_TOKEN", ` ${TOKEN}\n`);
  vi.stubEnv("N8N_ALERT_WEBHOOK_URL", "https://n8n.test/webhook/impulsemotion-alerts");
  vi.stubEnv("N8N_DM_WEBHOOK_URL", "");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    const a = answers[new URL(url).pathname.replace("/api/", "")]();
    if (a instanceof Error) throw a;
    return a;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("private Slack messages, without n8n", () => {
  it("opens the private conversation, then posts in it", async () => {
    await sendSlackDm(MEMBER, "Bonjour");
    expect(methods()).toEqual(["conversations.open", "chat.postMessage"]);
    expect(sent[0].body).toEqual({ users: MEMBER });
    expect(sent[1].body).toEqual({ channel: "D0123456789", text: "Bonjour", mrkdwn: true, unfurl_links: false, unfurl_media: false });
    for (const s of sent) {
      expect(s.url.startsWith("https://slack.com/api/")).toBe(true);
      expect(s.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("is configured by the token alone, and n8n stays the road without it", async () => {
    vi.stubEnv("N8N_ALERT_WEBHOOK_URL", "");
    expect(dmConfigured()).toBe(true);
    vi.stubEnv("SLACK_BOT_TOKEN", " ");
    expect(dmConfigured()).toBe(false);
    vi.stubEnv("N8N_ALERT_WEBHOOK_URL", "https://n8n.test/webhook/impulsemotion-alerts");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { sent.push({ url, method: "POST", headers: {}, body: null }); return Response.json({ ok: true }); }));
    await sendSlackDm(MEMBER, "Bonjour");
    expect(sent.map((s) => s.url)).toEqual(["https://n8n.test/webhook/impulsemotion-dm"]);
  });

  it("finds a member by e-mail; unknown or deactivated is nobody", async () => {
    expect(await lookupSlackUser("Melvin+a@Impulse-Analytics.com")).toEqual({ id: MEMBER, name: "Melvin" });
    expect(new URL(sent[0].url).searchParams.get("email")).toBe("melvin+a@impulse-analytics.com");
    expect(sent[0].method).toBe("GET");
    answers["users.lookupByEmail"] = refuses("users_not_found");
    expect(await lookupSlackUser("melvin@impulse-analytics.com")).toBeNull();
    answers["users.lookupByEmail"] = ok({ user: { id: MEMBER, deleted: true } });
    expect(await lookupSlackUser("melvin@impulse-analytics.com")).toBeNull();
  });

  it("a failing search is an error, never « nobody »", async () => {
    answers["users.lookupByEmail"] = refuses("missing_scope", { needed: "users:read.email" });
    const e = await failure(lookupSlackUser("melvin@impulse-analytics.com"));
    expect(e.detail).toBe("users.lookupByEmail : missing_scope (users:read.email)");
    answers["users.lookupByEmail"] = ok({ user: {} });
    await failure(lookupSlackUser("melvin@impulse-analytics.com"));
  });

  it("never posts outside a direct conversation", async () => {
    for (const channel of [{ id: "C0123456789" }, {}, null]) {
      answers["conversations.open"] = ok({ channel });
      expect((await failure(sendSlackDm(MEMBER, "x"))).uncertain).toBe(false);
    }
    expect(methods()).not.toContain("chat.postMessage");
    await expect(sendSlackDm("C0123456789", "x")).rejects.toThrow("destinataire Slack invalide");
  });

  it("knows what was not delivered from what may have been", async () => {
    const timeout = Object.assign(new Error("t"), { name: "TimeoutError" });
    const refusedConnection = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const post: Array<[() => Answer, boolean]> = [
      [refuses("invalid_auth"), false], [refuses("ratelimited", {}, 429), false], [() => new Response("", { status: 429 }), false],
      [() => refusedConnection, false], [() => timeout, true], [() => new TypeError("fetch failed"), true],
      [refuses("internal_error"), true], [refuses("fatal_error"), true], [() => new Response("oups", { status: 502 }), true], [() => new Response("", { status: 200 }), true],
    ];
    for (const [answer, uncertain] of post) {
      answers["chat.postMessage"] = answer;
      expect((await failure(sendSlackDm(MEMBER, "x"))).uncertain).toBe(uncertain);
    }
    // Before the message itself, nothing can have been delivered.
    answers["conversations.open"] = () => timeout;
    expect((await failure(sendSlackDm(MEMBER, "x"))).uncertain).toBe(false);
  });

  it("never falls back on n8n, and never shows the token", async () => {
    answers["chat.postMessage"] = () => new TypeError(`"Bearer ${TOKEN}" is an invalid header value`);
    const e = await failure(sendSlackDm(MEMBER, "x"));
    expect(`${e.message} ${e.detail}`).not.toContain(TOKEN);
    expect(sent.some((s) => s.url.includes("n8n"))).toBe(false);
  });
});
