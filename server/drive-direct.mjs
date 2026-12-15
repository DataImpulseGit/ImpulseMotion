/**
 * Google Drive, called directly by the relay (no CLI, no model): the client
 * folders of the agency. Identity: the shared data@ account whose short-lived
 * token server/gws-auth.mjs mints (the same one the gws MCP server uses).
 *
 * Layout in that Drive (created on demand, ids kept by the app):
 *   <DRIVE_CLIENTS_ROOT_NAME>/            « ImpulseMotion – Clients »
 *     <Client>/                           one folder per client (Dashboard)
 *       Designs/<design name>/            exports of a FigCraft design
 *       …                                 whatever the team drops there
 *
 * Every call is scoped to a folder id the app passes; names are cleaned,
 * nothing is ever deleted here.
 */

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const ROOT_NAME = (process.env.DRIVE_CLIENTS_ROOT_NAME || "ImpulseMotion – Clients").trim();
/** Optional: pin the root folder id instead of finding it by name. */
const ROOT_ID = (process.env.DRIVE_CLIENTS_ROOT_ID || "").trim();
/** The domain the root folder is shared with (writer), e.g. impulse-analytics.com. Empty: no sharing step. */
const SHARE_DOMAIN = (process.env.DRIVE_CLIENTS_SHARE_DOMAIN || "impulse-analytics.com").trim();
const ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export class DriveError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function cleanName(name) {
  const s = String(name ?? "").replace(/[\u0000-\u001f/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return s || "Sans nom";
}

function esc(s) { return String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

async function call(getToken, method, url, { body = null, headers = {}, raw = false } = {}) {
  const token = await getToken();
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && !raw ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body ? { body: raw ? body : JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) {
    const msg = json?.error?.message || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new DriveError(`Drive ${res.status} : ${msg}`, res.status === 404 ? 404 : res.status === 403 ? 403 : 502);
  }
  return json;
}

async function findChildFolder(getToken, parentId, name) {
  const q = `name = '${esc(name)}' and mimeType = '${FOLDER_MIME}' and '${esc(parentId)}' in parents and trashed = false`;
  const out = await call(getToken, "GET", `${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,webViewLink)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  return out?.files?.[0] ?? null;
}

async function createFolder(getToken, parentId, name, description = "") {
  return call(getToken, "POST", `${API}/files?fields=id,name,webViewLink&supportsAllDrives=true`, {
    body: { name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}), ...(description ? { description: description.slice(0, 2000) } : {}) },
  });
}

/** The folder `name` under `parentId`, created when missing. → { id, name, webViewLink, created } */
export async function ensureFolder(getToken, parentId, name, description = "") {
  const clean = cleanName(name);
  if (parentId && !ID_RE.test(parentId)) throw new DriveError("dossier parent invalide", 400);
  const found = await findChildFolder(getToken, parentId || "root", clean);
  if (found) return { ...found, created: false };
  const made = await createFolder(getToken, parentId, clean, description);
  return { ...made, created: true };
}

let rootCache = null;
/** The agency's « Clients » root folder (found by name in the data@ Drive, created once, shared with the domain). */
export async function ensureRoot(getToken) {
  if (rootCache) return rootCache;
  if (ROOT_ID) {
    const f = await call(getToken, "GET", `${API}/files/${ROOT_ID}?fields=id,name,webViewLink&supportsAllDrives=true`);
    rootCache = { ...f, created: false };
    return rootCache;
  }
  const q = `name = '${esc(ROOT_NAME)}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`;
  const out = await call(getToken, "GET", `${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,webViewLink)&pageSize=5`);
  let root = out?.files?.[0] ?? null;
  let created = false;
  if (!root) {
    root = await createFolder(getToken, null, ROOT_NAME, "Un dossier par client ImpulseMotion : designs, exports, fichiers. Créé par le relay.");
    created = true;
    if (SHARE_DOMAIN) {
      try {
        await call(getToken, "POST", `${API}/files/${root.id}/permissions?supportsAllDrives=true`, { body: { role: "writer", type: "domain", domain: SHARE_DOMAIN, allowFileDiscovery: false } });
      } catch (e) {
        console.error(`[drive] partage du dossier racine avec ${SHARE_DOMAIN} refusé : ${e.message}`);
      }
    }
  }
  rootCache = { ...root, created };
  return rootCache;
}

/** The client's folder (under the root), created when missing. */
export async function ensureClientFolder(getToken, { name, description = "" }) {
  const root = await ensureRoot(getToken);
  const folder = await ensureFolder(getToken, root.id, name, description);
  return { ...folder, rootId: root.id };
}

/** Files and folders directly inside `folderId`, newest first. */
export async function listFolder(getToken, folderId, { limit = 100 } = {}) {
  if (!ID_RE.test(folderId)) throw new DriveError("dossier invalide", 400);
  const q = `'${esc(folderId)}' in parents and trashed = false`;
  const fields = "files(id,name,mimeType,size,modifiedTime,webViewLink,iconLink,thumbnailLink)";
  const out = await call(getToken, "GET", `${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(fields)}&orderBy=folder,modifiedTime desc&pageSize=${Math.min(200, Math.max(1, limit))}&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  return (out?.files ?? []).map((f) => ({
    id: f.id, name: f.name, mimeType: f.mimeType, bytes: f.size ? Number(f.size) : null, modifiedTime: f.modifiedTime ?? null,
    webViewLink: f.webViewLink ?? null, iconLink: f.iconLink ?? null, thumbnailLink: f.thumbnailLink ?? null, isFolder: f.mimeType === FOLDER_MIME,
  }));
}

export async function getFolder(getToken, folderId) {
  if (!ID_RE.test(folderId)) throw new DriveError("dossier invalide", 400);
  const f = await call(getToken, "GET", `${API}/files/${folderId}?fields=id,name,webViewLink,trashed,mimeType&supportsAllDrives=true`);
  if (!f || f.trashed || f.mimeType !== FOLDER_MIME) return null;
  return { id: f.id, name: f.name, webViewLink: f.webViewLink ?? null };
}

const GOOGLE_MIME_RE = /^application\/vnd\.google-apps\.(spreadsheet|document|presentation)$/;

/**
 * Uploads (or replaces, same name) a file into `folderId`. With `convertTo`
 * (a Google type such as application/vnd.google-apps.spreadsheet) the
 * metadata asks Drive for that type while the media part keeps the real one
 * (text/csv…): Drive converts on the way in, so a CSV lands as a Google Sheet.
 * → { id, name, mimeType, webViewLink, bytes, replaced }
 */
export async function uploadFile(getToken, folderId, { name, mimeType, data, convertTo }) {
  if (!ID_RE.test(folderId)) throw new DriveError("dossier invalide", 400);
  const clean = cleanName(name);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "base64");
  if (!buf.length) throw new DriveError("fichier vide", 400);
  if (buf.length > MAX_UPLOAD_BYTES) throw new DriveError("fichier > 25 Mo", 413);
  const type = typeof mimeType === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream";
  const target = typeof convertTo === "string" && GOOGLE_MIME_RE.test(convertTo) ? convertTo : null;
  if (convertTo && !target) throw new DriveError("conversion demandée vers un type inconnu", 400);
  // Same name already there → new version of that file (no duplicates in the folder); a conversion only replaces a file of the target type.
  const q = `name = '${esc(clean)}' and '${esc(folderId)}' in parents and trashed = false and mimeType ${target ? `= '${target}'` : `!= '${FOLDER_MIME}'`}`;
  const existing = (await call(getToken, "GET", `${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`))?.files?.[0] ?? null;
  const boundary = `im-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const meta = { name: clean, ...(existing ? {} : { parents: [folderId] }), ...(target ? { mimeType: target } : {}) };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
    buf,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const url = existing
    ? `${UPLOAD_API}/files/${existing.id}?uploadType=multipart&fields=id,name,mimeType,webViewLink&supportsAllDrives=true`
    : `${UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,webViewLink&supportsAllDrives=true`;
  const out = await call(getToken, existing ? "PATCH" : "POST", url, { body, raw: true, headers: { "Content-Type": `multipart/related; boundary=${boundary}` } });
  return { id: out.id, name: out.name, mimeType: out.mimeType ?? (target || type), webViewLink: out.webViewLink ?? null, bytes: buf.length, replaced: !!existing };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Shares one file with one person (a client exporting a table from their bot).
 * Silent when the address is a Google account; Drive refuses that for other
 * addresses, so then the invitation e-mail is sent (the only way in for them).
 */
export async function shareFile(getToken, fileId, { email, role = "writer", message = "" }) {
  if (!ID_RE.test(String(fileId || ""))) throw new DriveError("fichier invalide", 400);
  const to = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(to)) throw new DriveError("adresse invalide", 400);
  const r = role === "reader" ? "reader" : "writer";
  const url = (notify) => `${API}/files/${fileId}/permissions?supportsAllDrives=true&sendNotificationEmail=${notify}${notify && message ? `&emailMessage=${encodeURIComponent(String(message).slice(0, 500))}` : ""}`;
  try {
    await call(getToken, "POST", url(false), { body: { role: r, type: "user", emailAddress: to } });
    return { shared: true, notified: false };
  } catch (e) {
    if (!(e instanceof DriveError) || e.status === 404) throw e;
    await call(getToken, "POST", url(true), { body: { role: r, type: "user", emailAddress: to } });
    return { shared: true, notified: true };
  }
}

// ── Monthly decks published by Mo (lib/mo/monthly-share.ts in the application) ──────────────────────────────

const SLIDES_MIME = "application/vnd.google-apps.presentation";
/**
 * The mark of a deck made by Mo. An app property is private to our OAuth client: nobody can put it on a file
 * by hand, so « is this ours? » never rests on a link written on a card.
 */
export const DECK_MARK = "monthly";
/** Time the conversion and the mark itself may add to the « modified » date of a deck nobody touched. */
const TOUCH_TOLERANCE_MS = 60_000;
const DECK_KEY_RE = /^[A-Za-z0-9_:-]{3,100}$/;
const DECK_FIELDS = "id,name,webViewLink,modifiedTime,appProperties,lastModifyingUser(me),permissions(type,emailAddress,domain)";
export const MAX_SHARE = 10;

const onAgencyDomain = (d) => { const x = String(d ?? "").trim().toLowerCase(); return !!SHARE_DOMAIN && (x === SHARE_DOMAIN || x.endsWith(`.${SHARE_DOMAIN}`)); };
/** Somebody outside the agency can open it. A list of rights Drive does not give counts as yes. */
const sharedOutside = (f) => !Array.isArray(f.permissions) || f.permissions.some((p) => (p.type === "domain" ? !onAgencyDomain(p.domain) : p.type === "anyone" || !onAgencyDomain(String(p.emailAddress ?? "").split("@").pop())));
/** Somebody worked on it since Mo published it. In doubt, yes: a second version costs nothing, a lost hour of retouching does. */
function touchedByHand(f) {
  if (f.lastModifyingUser?.me !== true) return true;
  const published = Date.parse(f.appProperties?.moPublishedAt ?? ""); const modified = Date.parse(f.modifiedTime ?? "");
  return !(Number.isFinite(published) && Number.isFinite(modified)) || modified - published > TOUCH_TOLERANCE_MS;
}

/**
 * Where a deck goes, given the files of the folder: over Mo's own latest version when nobody touched it, else a
 * new version beside it. Never over a file without Mo's mark (a deck made by hand under the same name), nor over
 * a deck the client can already open: the new text has not been read again.
 * → { replace: file | null, version, name, reason: "new" | "update" | "touched" | "shared" | "foreign" }
 */
export function chooseDeckTarget(files, base, key) {
  const versions = [];
  for (const f of files) {
    if (f.name === base) versions.push({ f, n: 1 });
    else if (typeof f.name === "string" && f.name.startsWith(`${base} (version `)) { const m = /^(\d{1,3})\)$/.exec(f.name.slice(`${base} (version `.length)); if (m) versions.push({ f, n: Number(m[1]) }); }
  }
  if (!versions.length) return { replace: null, version: 1, name: base, reason: "new" };
  const top = Math.max(...versions.map((v) => v.n));
  const latest = versions.filter((v) => v.n === top);
  const next = (reason) => ({ replace: null, version: top + 1, name: `${base} (version ${top + 1})`, reason });
  const ours = latest.length === 1 && latest[0].f.appProperties?.moDeck === DECK_MARK && latest[0].f.appProperties?.moKey === key ? latest[0].f : null;
  if (!ours) return next("foreign");
  if (touchedByHand(ours)) return next("touched");
  if (sharedOutside(ours)) return next("shared");
  return { replace: ours, version: top, name: ours.name, reason: "update" };
}

/** Publishes a monthly as Google Slides, marked as Mo's. → { id, webViewLink, version, reason, bytes } */
export async function publishDeck(getToken, folderId, { name, mimeType, data, key }) {
  if (!ID_RE.test(String(folderId || ""))) throw new DriveError("dossier invalide", 400);
  if (!DECK_KEY_RE.test(String(key || ""))) throw new DriveError("deck sans identifiant", 400);
  const base = cleanName(name);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ""), "base64");
  if (!buf.length) throw new DriveError("fichier vide", 400);
  if (buf.length > MAX_UPLOAD_BYTES) throw new DriveError("fichier > 25 Mo", 413);
  const type = typeof mimeType === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream";
  const q = `name contains '${esc(base)}' and '${esc(folderId)}' in parents and trashed = false and mimeType = '${SLIDES_MIME}'`;
  const found = await call(getToken, "GET", `${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`files(${DECK_FIELDS})`)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  const target = chooseDeckTarget(found?.files ?? [], base, key);
  const mark = { moDeck: DECK_MARK, moKey: key };
  const boundary = `im-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const meta = { name: target.name, mimeType: SLIDES_MIME, appProperties: mark, ...(target.replace ? {} : { parents: [folderId] }) };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
    buf,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const url = `${UPLOAD_API}/files${target.replace ? `/${target.replace.id}` : ""}?uploadType=multipart&fields=id,name,webViewLink,modifiedTime&supportsAllDrives=true`;
  const out = await call(getToken, target.replace ? "PATCH" : "POST", url, { body, raw: true, headers: { "Content-Type": `multipart/related; boundary=${boundary}` } });
  // The date Drive gave this version: what tells a retouched deck later. Not written = counted as retouched, so a new version, never a loss.
  await call(getToken, "PATCH", `${API}/files/${out.id}?fields=id&supportsAllDrives=true`, { body: { appProperties: { ...mark, moPublishedAt: out.modifiedTime ?? "" } } })
    .catch((e) => console.error(`[drive] date du deck non notée : ${e.message}`));
  return { id: out.id, webViewLink: out.webViewLink ?? null, version: target.version, reason: target.reason, bytes: buf.length };
}

const SHARE_EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/**
 * Gives people access to a deck Mo published, and to nothing else: the mark is read on the file itself. One
 * person at a time, by address: no link for anyone, no whole domain. One address that fails does not stop the others.
 * → { results: [{ email, ok, notified?, error? }] }
 */
export async function shareDeck(getToken, fileId, { emails, role }) {
  if (!ID_RE.test(String(fileId || ""))) throw new DriveError("fichier invalide", 400);
  if (role !== "reader" && role !== "writer") throw new DriveError("droit inconnu (lecture ou modification)", 400);
  const list = [...new Set((Array.isArray(emails) ? emails : []).map((e) => String(e ?? "").trim().toLowerCase()))];
  if (!list.length) throw new DriveError("aucune adresse", 400);
  if (list.length > MAX_SHARE) throw new DriveError(`${MAX_SHARE} adresses au plus`, 400);
  if (list.some((e) => !SHARE_EMAIL_RE.test(e))) throw new DriveError("adresse invalide", 400);
  const f = await call(getToken, "GET", `${API}/files/${fileId}?fields=id,mimeType,trashed,appProperties&supportsAllDrives=true`);
  if (!f || f.trashed || f.mimeType !== SLIDES_MIME || f.appProperties?.moDeck !== DECK_MARK) throw new DriveError("ce fichier n'est pas un deck publié par Mo : je ne le partage pas", 403);
  const results = [];
  for (const email of list) {
    try { const r = await shareFile(getToken, fileId, { email, role }); results.push({ email, ok: true, notified: r.notified }); }
    catch (e) { results.push({ email, ok: false, error: e instanceof Error ? e.message.slice(0, 200) : "refusé" }); }
  }
  return { results };
}
