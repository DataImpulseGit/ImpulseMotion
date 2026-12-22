import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";

const dir = mkdtempSync(join(tmpdir(), "gonogo-"));
process.env.AGNES_MEDIA_DIR = dir;
process.env.RELAY_SHARED_SECRET = "s".repeat(32);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let m: any;
let server: http.Server;
let base = "";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(64, 2)]);

beforeAll(async () => {
  m = await import("../../server/gonogo-media.mjs");
  server = http.createServer((req, res) => m.handleSignedUpload(req, res, new URL(req.url ?? "/", "http://x")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const link = (name: string, ttl = 600) => {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  return `${base}/gonogo/upload/${name}?exp=${exp}&sig=${m.uploadSignature(name, exp)}`;
};

describe("relay — fichiers Go / No go", () => {
  it("reconnaît les formats par leurs premiers octets", () => {
    expect(m.sniff(PNG)).toBe("png");
    expect(m.sniff(MP4)).toBe("mp4");
    expect(m.sniff(Buffer.from("<html>bonjour le monde</html>"))).toBe(null);
  });
  it("lit l'id d'un lien Drive", () => {
    expect(m.driveFileId("https://drive.google.com/file/d/1nCaDRTYU3M6syOU1qHQLhzZTl1TbsQM2/view?usp=sharing")).toBe("1nCaDRTYU3M6syOU1qHQLhzZTl1TbsQM2");
    expect(m.driveFileId("https://drive.google.com/open?id=1nCaDRTYU3M6syOU1qHQLhzZTl1TbsQM2")).toBe("1nCaDRTYU3M6syOU1qHQLhzZTl1TbsQM2");
    expect(m.driveFileId("https://example.com/file/d/1nCaDRTYU3M6syOU1qHQLhzZTl1TbsQM2")).toBe(null);
  });
  it("dépôt signé : écrit le fichier une fois, refuse la réécriture", async () => {
    const name = "gn_aaaaaaaaaaaa1111.png";
    const r = await fetch(link(name), { method: "PUT", body: PNG });
    expect(r.status).toBe(200);
    expect(readFileSync(join(dir, name)).equals(PNG)).toBe(true);
    const again = await fetch(link(name), { method: "PUT", body: PNG });
    expect(again.status).toBe(409);
  });
  it("dépôt : signature fausse, lien expiré, mauvais type → refusé, rien d'écrit", async () => {
    const name = "gn_bbbbbbbbbbbb2222.png";
    const bad = link(name).replace(/sig=[a-f0-9]{4}/, "sig=0000");
    expect((await fetch(bad, { method: "PUT", body: PNG })).status).toBe(403);
    expect((await fetch(link(name, -10), { method: "PUT", body: PNG })).status).toBe(403);
    expect((await fetch(link(name), { method: "PUT", body: MP4 })).status).toBe(415);
    expect((await fetch(link(name), { method: "PUT", body: Buffer.from("pas une image du tout, du texte") })).status).toBe(415);
    expect(existsSync(join(dir, name))).toBe(false);
  });
  it("un nom hors du format de l'app est refusé", async () => {
    expect((await fetch(link("../evil.png"), { method: "PUT", body: PNG })).status).toBe(403);
  });
  it("base64 et stat", () => {
    const out = m.saveBase64("gn_cccccccccccc3333.mp4", MP4.toString("base64"));
    expect(out).toMatchObject({ kind: "video", bytes: MP4.length });
    expect(m.stat("gn_cccccccccccc3333.mp4")).toMatchObject({ exists: true, type: "mp4" });
    expect(m.stat("gn_dddddddddddd4444.png")).toEqual({ exists: false });
  });
  it("lien vers une adresse privée refusé", async () => {
    await expect(m.fetchToMedia("gn_eeeeeeeeeeee5555.png", "https://127.0.0.1/x.png", null)).rejects.toThrow(/privée/);
    await expect(m.fetchToMedia("gn_eeeeeeeeeeee5555.png", "http://example.com/x.png", null)).rejects.toThrow(/https/);
  });
});
