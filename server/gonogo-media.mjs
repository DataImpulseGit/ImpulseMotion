/**
 * Créas Go / No go — files of the creatives, on the relay's disk (the same
 * folder as the Studio media, MEDIA_DIR of server/agnes.mjs, served by the
 * signed GET /media/<name> links).
 *
 * Three ways in, all ending in MEDIA_DIR/<name> where <name> is chosen by the
 * app (gn_<id>.<ext>), never by the sender:
 *   - PUT /gonogo/upload/<name>?exp=&sig=  signed, short-lived link the app hands
 *     out (MCP tool gonogo_upload_link): raw bytes, up to MAX_BYTES, from curl or
 *     a browser. No bearer: the signature is the right to write that one name.
 *   - POST /api/gonogo/fetch {url, name}    bearer: the relay downloads a link
 *     (Google Drive with the data@ identity, or any public https address).
 *   - POST /api/gonogo/base64 {data, name}  bearer: a small file sent inline.
 * GET /api/gonogo/stat?name=                bearer: is the file there, and what is it.
 *
 * Every file is checked by its first bytes (PNG, JPEG, WebP, MP4/MOV) and its
 * family must match the extension of the name. A name is never overwritten.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync, renameSync, unlinkSync, openSync, writeSync, closeSync, readSync } from "node:fs";
import { join } from "node:path";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { MEDIA_DIR } from "./agnes.mjs";

export const MAX_BYTES = 45 * 1024 * 1024;
export const NAME_RE = /^gn_[a-z0-9]{8,40}\.(png|jpg|webp|mp4)$/;

function ensureDir() {
  if (!existsSync(MEDIA_DIR)) mkdirSync(MEDIA_DIR, { recursive: true, mode: 0o700 });
}

const uploadKey = () => createHmac("sha256", process.env.RELAY_SHARED_SECRET || "").update("impulsemotion-gonogo-upload").digest();
export const uploadSignature = (name, exp) => createHmac("sha256", uploadKey()).update(`${name}:${exp}`).digest("hex");

class GonogoError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

/** What the first bytes say: "png" | "jpg" | "webp" | "mp4" | null (mp4 covers QuickTime .mov, played as video/mp4). */
export function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 4, 8) === "ftyp") return "mp4";
  return null;
}
const family = (ext) => (ext === "mp4" ? "video" : "image");

function check(name) {
  if (!NAME_RE.test(name)) throw new GonogoError("nom de fichier refusé");
  if (existsSync(join(MEDIA_DIR, name))) throw new GonogoError("ce fichier existe déjà", 409);
}

/** Writes bytes under `name` once their type matches its extension. */
function store(name, buf) {
  check(name);
  if (!buf.length) throw new GonogoError("fichier vide");
  if (buf.length > MAX_BYTES) throw new GonogoError(`fichier trop lourd (${Math.round(MAX_BYTES / 1024 / 1024)} Mo max)`, 413);
  const kind = sniff(buf);
  const ext = name.split(".").pop();
  if (!kind) throw new GonogoError("format non reconnu : PNG, JPEG, WebP, MP4 ou MOV seulement", 415);
  if (family(kind) !== family(ext)) throw new GonogoError(`le fichier est un${family(kind) === "video" ? "e vidéo" : "e image"}, pas un${family(ext) === "video" ? "e vidéo" : "e image"}`, 415);
  ensureDir();
  const tmp = join(MEDIA_DIR, `.${name}.part`);
  writeFileSync(tmp, buf, { mode: 0o600 });
  renameSync(tmp, join(MEDIA_DIR, name));
  return { name, bytes: buf.length, kind: family(ext), type: kind };
}

export function stat(name) {
  if (!NAME_RE.test(name)) throw new GonogoError("nom de fichier refusé");
  const path = join(MEDIA_DIR, name);
  if (!existsSync(path)) return { exists: false };
  const fd = openSync(path, "r");
  const head = Buffer.alloc(16);
  try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
  return { exists: true, bytes: statSync(path).size, type: sniff(head) };
}

export function saveBase64(name, data) {
  const m = /^(?:data:[a-z0-9.+/-]+;base64,)?([A-Za-z0-9+/=\s]+)$/i.exec(typeof data === "string" ? data : "");
  if (!m) throw new GonogoError("base64 invalide");
  return store(name, Buffer.from(m[1].replace(/\s+/g, ""), "base64"));
}

// ── Signed upload (PUT /gonogo/upload/<name>) ─────────────────────────────

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "600",
};

/** Streams the body to disk with a cap; the signature names the only file it may create. */
export function handleSignedUpload(req, res, url) {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", ...CORS }); res.end(JSON.stringify(obj)); };
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); res.end(); return; }
  if (req.method !== "PUT" && req.method !== "POST") return send(405, { error: "PUT attendu" });
  const name = decodeURIComponent(url.pathname.slice("/gonogo/upload/".length));
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") || "";
  if ((process.env.RELAY_SHARED_SECRET || "").length < 16) return send(503, { error: "relay non configuré" });
  if (!NAME_RE.test(name) || !Number.isFinite(exp) || exp < Date.now() / 1000 || !/^[a-f0-9]{64}$/.test(sig)) return send(403, { error: "lien de dépôt invalide ou expiré : redemandez un lien" });
  if (!timingSafeEqual(Buffer.from(uploadSignature(name, exp), "hex"), Buffer.from(sig, "hex"))) return send(403, { error: "lien de dépôt invalide" });
  try { check(name); } catch (e) { return send(e.status || 400, { error: e.message }); }
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > MAX_BYTES) { req.resume(); return send(413, { error: "fichier trop lourd (45 Mo max)" }); }

  ensureDir();
  const tmp = join(MEDIA_DIR, `.${name}.part`);
  const fd = openSync(tmp, "w", 0o600);
  let total = 0;
  let head = Buffer.alloc(0);
  let failed = false;
  const abort = (code, msg) => {
    if (failed) return;
    failed = true;
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(tmp); } catch { /* gone */ }
    send(code, { error: msg });
    req.destroy();
  };
  req.on("data", (c) => {
    if (failed) return;
    total += c.length;
    if (total > MAX_BYTES) return abort(413, "fichier trop lourd (45 Mo max)");
    if (head.length < 16) head = Buffer.concat([head, c.subarray(0, 16 - head.length)]);
    writeSync(fd, c);
  });
  req.on("error", () => abort(400, "envoi interrompu"));
  req.on("end", () => {
    if (failed) return;
    closeSync(fd);
    const kind = sniff(head);
    const ext = name.split(".").pop();
    if (!total) { failed = true; try { unlinkSync(tmp); } catch { /* gone */ } return send(400, { error: "fichier vide" }); }
    if (!kind || family(kind) !== family(ext)) {
      failed = true;
      try { unlinkSync(tmp); } catch { /* gone */ }
      return send(415, { error: kind ? `le fichier est un${family(kind) === "video" ? "e vidéo" : "e image"} : redemandez un lien avec le bon type` : "format non reconnu : PNG, JPEG, WebP, MP4 ou MOV seulement" });
    }
    renameSync(tmp, join(MEDIA_DIR, name));
    console.log(`[gonogo] dépôt ${name} (${total} o)`);
    send(200, { ok: true, name, bytes: total });
  });
}

// ── Download from a link (Drive or public https) ──────────────────────────

/** Google Drive file id of a share link, or null. */
export function driveFileId(link) {
  try {
    const u = new URL(link);
    if (!/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$|^drive\.usercontent\.google\.com$/.test(u.hostname)) return null;
    const m = /\/file\/d\/([A-Za-z0-9_-]{10,128})/.exec(u.pathname);
    const id = m ? m[1] : u.searchParams.get("id");
    return id && /^[A-Za-z0-9_-]{10,128}$/.test(id) ? id : null;
  } catch { return null; }
}

function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

/** Refuses anything that is not https to a public address (the relay sits next to the database). */
async function assertPublic(link) {
  let u;
  try { u = new URL(link); } catch { throw new GonogoError("lien invalide"); }
  if (u.protocol !== "https:") throw new GonogoError("seuls les liens https sont acceptés");
  if (u.username || u.password) throw new GonogoError("lien refusé");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new GonogoError(`adresse introuvable : ${host}`);
  if (addrs.some((a) => privateAddress(a.address))) throw new GonogoError("lien refusé (adresse privée)");
  return u;
}

async function readCapped(res) {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new GonogoError("fichier trop lourd (45 Mo max)", 413);
  const chunks = [];
  let total = 0;
  for await (const c of res.body) {
    total += c.length;
    if (total > MAX_BYTES) throw new GonogoError("fichier trop lourd (45 Mo max)", 413);
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks);
}

/** Public https download, redirects followed by hand so every hop is checked. */
async function fetchPublic(link) {
  let current = link;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(current);
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(120_000), headers: { "User-Agent": "ImpulseMotion-GoNoGo/1.0" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      continue;
    }
    if (!res.ok || !res.body) throw new GonogoError(`téléchargement refusé (${res.status}) : le lien est-il public ?`, 422);
    return readCapped(res);
  }
  throw new GonogoError("trop de redirections", 422);
}

/**
 * Downloads `link` into MEDIA_DIR/<name>. A Google Drive link is read with the
 * data@ identity first (files shared with the agency), then as a public file.
 */
export async function fetchToMedia(name, link, getDriveToken) {
  check(name);
  const id = driveFileId(String(link || ""));
  if (id) {
    let token = null;
    try { token = getDriveToken ? await getDriveToken() : null; } catch { token = null; }
    if (token) {
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120_000) });
      if (res.ok && res.body) return store(name, await readCapped(res));
      if (res.status !== 404 && res.status !== 403) throw new GonogoError(`Drive ${res.status}`, 502);
    }
    try {
      return store(name, await fetchPublic(`https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`));
    } catch (e) {
      if (e instanceof GonogoError && e.status === 415) throw new GonogoError("fichier Drive illisible : partagez-le avec data@impulse-analytics.com (ou « tous les utilisateurs disposant du lien »)", 422);
      throw e;
    }
  }
  return store(name, await fetchPublic(String(link || "")));
}

/** Routes of the relay (bearer already checked by the caller). */
export async function handleApi(req, res, url, { readBody, getDriveToken }) {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  try {
    if (url.pathname === "/api/gonogo/stat" && req.method === "GET") return send(200, stat(url.searchParams.get("name") || ""));
    if (url.pathname === "/api/gonogo/fetch" && req.method === "POST") {
      const body = await readBody(req);
      const out = await fetchToMedia(String(body?.name || ""), String(body?.url || ""), getDriveToken);
      console.log(`[gonogo] lien → ${out.name} (${out.bytes} o)`);
      return send(200, out);
    }
    if (url.pathname === "/api/gonogo/base64" && req.method === "POST") {
      const body = await readBody(req, 64 * 1024 * 1024);
      const out = saveBase64(String(body?.name || ""), body?.data);
      console.log(`[gonogo] base64 → ${out.name} (${out.bytes} o)`);
      return send(200, out);
    }
    return send(404, { error: "not found" });
  } catch (e) {
    const status = e instanceof GonogoError ? e.status : e?.status === 413 ? 413 : 502;
    if (!(e instanceof GonogoError)) console.error("[gonogo]", e?.message || e);
    return send(status, { error: e?.message || String(e) });
  }
}
