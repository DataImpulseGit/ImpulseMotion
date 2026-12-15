/** The decks of Mo in Google Drive, against a simulated Drive: nothing here leaves the machine. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseDeckTarget, publishDeck, shareDeck, shareFile } from "../../server/drive-direct.mjs";

const SLIDES = "application/vnd.google-apps.presentation";
const FOLDER = "folder_0123456789";
interface F { id: string; name: string; mimeType: string; modifiedTime: string; appProperties?: Record<string, string>; lastModifyingUser: { me: boolean }; permissions?: Array<Record<string, string>>; body?: string; trashed?: boolean }
const AGENCY = [{ type: "user", emailAddress: "data@impulse-analytics.com" }, { type: "domain", domain: "impulse-analytics.com" }];

/** Drive in memory: files listed by name and folder, created, replaced, shared. */
function fakeDrive() {
  const files = new Map<string, F>(); let clock = Date.parse("2026-12-01T10:00:00Z"); let n = 0;
  const grants: Array<{ id: string; body: Record<string, unknown>; url: string }> = []; const refuse = new Set<string>();
  const now = () => new Date(clock).toISOString();
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchMock = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)); const method = init.method ?? "GET";
    const perm = /\/files\/([^/]+)\/permissions$/.exec(url.pathname);
    if (perm) { const body = JSON.parse(String(init.body)); if (refuse.has(body.emailAddress)) return reply({ error: { message: "refusé" } }, 403); grants.push({ id: perm[1], body, url: url.href }); return reply({ id: "p" }); }
    const id = /\/files\/([^/]+)$/.exec(url.pathname)?.[1];
    if (url.pathname.startsWith("/upload/")) {
      const raw = Buffer.from(init.body as Uint8Array).toString("utf8"); const meta = JSON.parse(raw.split("\r\n\r\n")[1].split("\r\n")[0]) as Partial<F>;
      clock += 1000;
      const f: F = { ...(id ? files.get(id)! : { id: `deck_000000000${++n}`, permissions: AGENCY }), ...meta, modifiedTime: now(), lastModifyingUser: { me: true }, body: raw } as F;
      files.set(f.id, f); return reply({ id: f.id, name: f.name, webViewLink: `https://docs.google.com/presentation/d/${f.id}/edit`, modifiedTime: f.modifiedTime });
    }
    if (method === "PATCH" && id) { const f = files.get(id)!; Object.assign(f, { appProperties: { ...f.appProperties, ...JSON.parse(String(init.body)).appProperties } }); return reply({ id }); }
    if (id) { const f = files.get(id); return f ? reply(f) : reply({ error: { message: "introuvable" } }, 404); }
    return reply({ files: [...files.values()] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { files, grants, refuse, fetchMock, later: (ms: number) => { clock += ms; }, now };
}
const token = async () => "t";
const deck = (text = "v1") => ({ name: "Naturalia - Monthly Novembre 2026", mimeType: "application/pptx", data: Buffer.from(text), key: "dash_nat:2026-11" });

let drive: ReturnType<typeof fakeDrive>;
beforeEach(() => { drive = fakeDrive(); });
afterEach(() => vi.unstubAllGlobals());

describe("Monthly dans le Drive — publication", () => {
  it("crée le deck avec la marque de Mo, et le met à jour tant que personne n'y a touché", async () => {
    const a = await publishDeck(token, FOLDER, deck());
    expect(a).toMatchObject({ version: 1, reason: "new" });
    expect(drive.files.get(a.id)!.appProperties).toMatchObject({ moDeck: "monthly", moKey: "dash_nat:2026-11", moPublishedAt: drive.files.get(a.id)!.modifiedTime });
    drive.later(3_600_000);
    const b = await publishDeck(token, FOLDER, deck("v2"));
    expect(b).toMatchObject({ id: a.id, version: 1, reason: "update" });
    expect(drive.files.size).toBe(1);
    expect(drive.files.get(a.id)!.body).toContain("v2");
    expect(drive.grants).toEqual([]);
  });

  it("retouché à la main : une version 2, l'original intact ; la suivante remplace la version 2", async () => {
    const a = await publishDeck(token, FOLDER, deck());
    drive.later(3_600_000);
    Object.assign(drive.files.get(a.id)!, { modifiedTime: drive.now(), body: "retouches de Camille", lastModifyingUser: { me: false } });
    const b = await publishDeck(token, FOLDER, deck("v2"));
    expect(b).toMatchObject({ version: 2, reason: "touched" });
    expect(b.id).not.toBe(a.id);
    expect(drive.files.get(a.id)!.body).toBe("retouches de Camille");
    expect(drive.files.get(b.id)!.name).toBe("Naturalia - Monthly Novembre 2026 (version 2)");
    expect(await publishDeck(token, FOLDER, deck("v3"))).toMatchObject({ id: b.id, version: 2, reason: "update" });
  });

  it("retouché depuis le compte data@ lui-même (même auteur, plus tard) : version 2 aussi ; dans le doute, pareil", async () => {
    const a = await publishDeck(token, FOLDER, deck());
    drive.later(600_000); drive.files.get(a.id)!.modifiedTime = drive.now();
    expect(await publishDeck(token, FOLDER, deck("v2"))).toMatchObject({ version: 2, reason: "touched" });
    const ours = { id: "deck_0000000001", name: "X", appProperties: { moDeck: "monthly", moKey: "k:1" }, lastModifyingUser: { me: true }, modifiedTime: "2026-12-01T10:00:00Z", permissions: AGENCY };
    expect(chooseDeckTarget([ours], "X", "k:1").reason).toBe("touched");
  });

  it("jamais par-dessus un fichier qui n'est pas de Mo, ni par-dessus un deck ouvert hors de l'agence", () => {
    const base = { id: "deck_0000000001", name: "X", lastModifyingUser: { me: true }, modifiedTime: "2026-12-01T10:00:00Z", permissions: AGENCY };
    const ours = { ...base, appProperties: { moDeck: "monthly", moKey: "k:1", moPublishedAt: "2026-12-01T10:00:00Z" } };
    expect(chooseDeckTarget([ours], "X", "k:1")).toMatchObject({ replace: { id: "deck_0000000001" }, reason: "update" });
    expect(chooseDeckTarget([base], "X", "k:1")).toMatchObject({ replace: null, version: 2, reason: "foreign" });
    expect(chooseDeckTarget([ours], "X", "autre:1").reason).toBe("foreign");
    expect(chooseDeckTarget([ours, { ...ours, id: "deck_0000000002" }], "X", "k:1").reason).toBe("foreign");
    for (const extra of [{ type: "user", emailAddress: "claire@naturalia.fr" }, { type: "anyone" }, { type: "domain", domain: "impulse-analytics.com.exemple.fr" }, { type: "user", emailAddress: "a@impulse-analytics.com.exemple.fr" }])
      expect(chooseDeckTarget([{ ...ours, permissions: [...AGENCY, extra] }], "X", "k:1").reason).toBe("shared");
    expect(chooseDeckTarget([{ ...ours, permissions: undefined }], "X", "k:1").reason).toBe("shared");
  });
});

describe("Monthly dans le Drive — partage", () => {
  it("refuse un fichier sans la marque de Mo, même avec un identifiant valide", async () => {
    drive.files.set("deck_0000000009", { id: "deck_0000000009", name: "Contrat", mimeType: SLIDES, modifiedTime: "", lastModifyingUser: { me: true } });
    await expect(shareDeck(token, "deck_0000000009", { emails: ["claire@naturalia.fr"], role: "reader" })).rejects.toMatchObject({ status: 403 });
    const a = await publishDeck(token, FOLDER, deck());
    for (const change of [{ trashed: true }, { mimeType: "application/pdf" }, { appProperties: { moDeck: "autre" } }]) {
      const before = { ...drive.files.get(a.id)! }; Object.assign(drive.files.get(a.id)!, change);
      await expect(shareDeck(token, a.id, { emails: ["claire@naturalia.fr"], role: "reader" })).rejects.toMatchObject({ status: 403 });
      drive.files.set(a.id, { ...before, trashed: false });
    }
    expect(drive.grants).toEqual([]);
  });

  it("donne l'accès personne par personne, jamais à tout le monde ni à un domaine ; un refus n'arrête pas les autres", async () => {
    const a = await publishDeck(token, FOLDER, deck());
    drive.refuse.add("bloque@naturalia.fr");
    const { results } = await shareDeck(token, a.id, { emails: ["Claire@Naturalia.fr", "bloque@naturalia.fr", "claire@naturalia.fr", "paul@naturalia.fr"], role: "reader" });
    expect(results.map((r: { email: string; ok: boolean }) => [r.email, r.ok])).toEqual([["claire@naturalia.fr", true], ["bloque@naturalia.fr", false], ["paul@naturalia.fr", true]]);
    expect(drive.grants.map((g) => [g.body.type, g.body.role, g.body.emailAddress])).toEqual([["user", "reader", "claire@naturalia.fr"], ["user", "reader", "paul@naturalia.fr"]]);
  });

  it("refuse un droit inconnu, une adresse douteuse, « anyone », un domaine, plus de dix adresses", async () => {
    const a = await publishDeck(token, FOLDER, deck());
    const ask = (emails: unknown, role: unknown = "reader") => shareDeck(token, a.id, { emails, role } as never);
    for (const role of ["owner", "commenter", "", null]) await expect(ask(["a@b.fr"], role)).rejects.toMatchObject({ status: 400 });
    for (const bad of [["anyone"], ["@naturalia.fr"], ["naturalia.fr"], ["a@b@c.fr"], ["Claire <claire@naturalia.fr>"], [{ type: "anyone" }], [], "a@b.fr"]) await expect(ask(bad)).rejects.toMatchObject({ status: 400 });
    await expect(ask(Array.from({ length: 11 }, (_, i) => `p${i}@naturalia.fr`))).rejects.toMatchObject({ status: 400 });
    expect(drive.grants).toEqual([]);
  });

  it("le partage du bot client garde son comportement : modification par défaut, sans la marque", async () => {
    await shareFile(token, "sheet_0123456789", { email: "client@exemple.fr" });
    expect(drive.grants[0].body).toMatchObject({ type: "user", role: "writer", emailAddress: "client@exemple.fr" });
  });
});
