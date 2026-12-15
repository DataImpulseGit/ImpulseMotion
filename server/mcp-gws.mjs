#!/usr/bin/env node
/**
 * MCP stdio "gws" — Google Workspace pour l'IA interne (staff) via le CLI
 * officiel Google Workspace (`gws`, paquet @googleworkspace/cli épinglé en
 * 0.22.5 par le kit HQ companies/impulse-analytics/connectors/google-workspace),
 * installé sur l'hôte du relay. Identité partagée data@impulse-analytics.com.
 *
 * Lancé par le relay (server/relay.mjs) avec, en env :
 *   GWS_ACCESS_TOKEN       — jeton d'accès OAuth court minté par server/gws-auth.mjs
 *   GWS_TOKEN_EXPIRES_AT   — expiration (ms epoch), informatif
 *   GWS_AUTH_ERROR         — message si aucun jeton n'a pu être obtenu
 *   GWS_EXPECTED_EMAIL     — identité attendue (défaut data@impulse-analytics.com)
 *   GWS_RUN_UID            — uid sous lequel gws tourne quand le relay est root (défaut 1000)
 *   WORKSPACE_DIR          — workspace de la conversation (le même que le bac à
 *                            sable, monté en /work) : source des uploads et
 *                            pièces jointes, destination des téléchargements
 *   GWS_NO_SHARING         — « 1 » dans une conversation de Mo : aucune commande
 *                            ne change qui a accès à un fichier (sharingRefusal).
 *                            Le partage y passe par un clic sur la carte, et
 *                            confirm_write, que le modèle remplit, n'est pas un clic
 *
 * Accès complet au CLI, comme un consultant sur Claude Code : lecture, création,
 * modification, envoi, upload et download. Garde-fous : jamais `auth` ni de
 * flag d'identité/config ; une écriture exige confirm_write=true (le modèle
 * n'y a droit que sur demande explicite du consultant) ; fichiers uniquement
 * dans le workspace de la conversation ; CLI lancé en utilisateur non
 * privilégié avec une configuration temporaire isolée ; jeton redacté.
 *
 * Le workspace est aussi celui du bac à sable : ce qu'il contient a pu être
 * posé par du code dicté par une injection, liens symboliques compris. Le CLI
 * n'y travaille donc jamais. Les fichiers à envoyer sont ouverts par ce
 * serveur sans suivre de lien (openDir), puis copiés dans un dossier de
 * transit que le bac à sable ne voit pas ; le CLI tourne dans ce dossier ; ce
 * qu'il a téléchargé est ensuite rangé dans le workspace, là encore sans
 * suivre de lien. Ce qui est vérifié est ce qui est envoyé. Les dossiers
 * temporaires (transit, configuration du CLI) sont créés hors du workspace,
 * où que pointe TMPDIR, et retirés quand le serveur s'arrête.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { capMiddle, fmtBytes, renderJson } from "./mcp-compact-generic.mjs";

const TOKEN = process.env.GWS_ACCESS_TOKEN || "";
const AUTH_ERROR = process.env.GWS_AUTH_ERROR || "";
const EXPECTED_EMAIL = process.env.GWS_EXPECTED_EMAIL || "data@impulse-analytics.com";
const RUN_UID = Number.isInteger(Number(process.env.GWS_RUN_UID)) ? Number(process.env.GWS_RUN_UID) : 1000;
const WORKSPACE_DIR = process.env.WORKSPACE_DIR && path.isAbsolute(process.env.WORKSPACE_DIR) && fs.existsSync(process.env.WORKSPACE_DIR)
  ? process.env.WORKSPACE_DIR : "";
const KIT_PATH = "companies/impulse-analytics/connectors/google-workspace";
const PINNED_VERSION = "0.22.5";
const INSTALL_HINT = `npm install -g @googleworkspace/cli@${PINNED_VERSION}`;
const TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_S = 300;
const OUTPUT_CAP = 30_000;
const MAX_PAGE_LIMIT = 10;
// Methods and helpers that never change anything: everything else is a write.
const READ_METHODS = new Set(["get", "list", "batchGet", "export", "download", "search", "getMetadata", "listLabels", "generateIds", "about"]);
const READ_HELPERS = new Set(["+triage", "+read"]);
const READ_SERVICES = new Set(["schema"]);
const WORD_RE = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
const HELPER_RE = /^\+[a-z][a-z0-9-]{0,30}$/;
const DOTTED_RE = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*){0,4}$/;
const FLAG_NAME_RE = /^[a-z][a-z0-9-]{0,30}$/;
// Flags that carry identity/config or are handled through dedicated fields.
const FLAG_DENY = new Set(["params", "json", "upload", "upload-content-type", "output", "o", "attach", "a", "sanitize", "page-all", "page-limit", "page-delay", "dry-run", "format", "help", "h", "version"]);
const FLAG_DENY_RE = /token|credential|secret|config|log|keyring|project/i;
const PATH_DIRS = (process.env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":").filter(Boolean);
const NO_SHARING = process.env.GWS_NO_SHARING === "1";
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

function findGws() {
  for (const dir of [...PATH_DIRS, "/usr/local/bin", "/usr/bin"]) {
    const p = path.join(dir, "gws");
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  return null;
}

function redact(text) {
  return TOKEN ? String(text || "").split(TOKEN).join("[REDACTED]") : String(text || "");
}

const capText = (text, cap = OUTPUT_CAP, hint = "") => capMiddle(text, cap, { hint }).text;

/** Chemins de l'hôte (workspace, dossier de transit) rendus sous leur nom côté modèle : /work. */
function modelPaths(text, hostDirs) {
  let out = String(text ?? "");
  for (const dir of hostDirs) if (dir) out = out.split(dir).join("/work");
  // Les chemins sont passés au CLI en ./ : il les rend parfois tels quels.
  return out.split("/work/./").join("/work/");
}

/**
 * stdout du CLI → texte pour le modèle. Le JSON indenté devient un tableau (une
 * ligne d'en-tête, une ligne par élément) ou du JSON minifié, sans retirer ni
 * réécrire de valeur : etag sert aux mises à jour conditionnelles, kind est
 * constant et ne coûte qu'une mention. Une erreur est seulement minifiée.
 */
function shapeStdout(stdout, { failed = false } = {}) {
  const r = renderJson(stdout, { table: !failed });
  return capText(r.text.trim(), OUTPUT_CAP, "réduis avec fields, pageSize ou une requête plus précise ; suite d'une liste : pageToken");
}

// ── Accès de l'hôte au workspace ────────────────────────────────────────────

/** Nom d'une entrée relativement à un dossier déjà ouvert (l'équivalent d'openat). */
const viaFd = (dirFd, name) => `/proc/self/fd/${dirFd}/${name}`;

/** Erreur d'ouverture dite avec le chemin côté modèle, lien symbolique nommé comme tel. */
function openError(e, dirFd, name, shown) {
  let link = e.code === "ELOOP";
  try { link = link || fs.lstatSync(viaFd(dirFd, name)).isSymbolicLink(); } catch { /* absent */ }
  if (link) return new Error(`Lien symbolique refusé : ${shown} — seuls les vrais fichiers du workspace sont envoyés ou remplacés`);
  if (e.code === "ENOENT") return new Error(`Fichier introuvable dans le workspace : ${shown} (list_files pour voir ce qui existe)`);
  return new Error(String(e.message).replace(/'\/proc\/self\/fd\/\d+\/[^']*'/, `'${shown}'`));
}

/**
 * Ouvre un dossier du workspace et rend son descripteur. La descente se fait
 * composant par composant, chaque ouverture relative au descripteur du parent
 * et en O_NOFOLLOW : un lien posé par le bac à sable, à n'importe quel niveau,
 * fait échouer l'ouverture au lieu d'emmener l'hôte ailleurs. `create` crée les
 * dossiers manquants (mkdir ne suit pas un lien) et les rend à RUN_UID.
 */
function openDir(parts, { create = false } = {}) {
  let fd = fs.openSync(WORKSPACE_DIR, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    parts.forEach((part, i) => {
      let made = false;
      if (create) { try { fs.mkdirSync(viaFd(fd, part), 0o755); made = true; } catch (e) { if (e.code !== "EEXIST") throw e; } }
      let next;
      try { next = fs.openSync(viaFd(fd, part), O_RDONLY | O_DIRECTORY | O_NOFOLLOW); }
      catch (e) { throw openError(e, fd, part, `/work/${parts.slice(0, i + 1).join("/")}`); }
      fs.closeSync(fd);
      fd = next;
      if (made && IS_ROOT) fs.fchownSync(fd, RUN_UID, RUN_UID);
    });
    return fd;
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

/** Chemin relatif à /work → composants dans le workspace de la conversation, ou erreur. */
function workspaceParts(p, { underOut = false } = {}) {
  if (!WORKSPACE_DIR) throw new Error("Pas de workspace dans cette conversation : les fichiers (upload, pièces jointes, téléchargements) ne sont disponibles que dans une conversation nommée avec le bac à sable.");
  const rel = String(p ?? "").replace(/^\/work\/?/, "").replace(/^\.\/+/, "");
  if (!rel) throw new Error("Chemin de fichier vide.");
  const abs = path.resolve(WORKSPACE_DIR, rel);
  if (!abs.startsWith(WORKSPACE_DIR + path.sep)) throw new Error(`Chemin hors du workspace : ${p}`);
  if (underOut && !abs.startsWith(path.join(WORKSPACE_DIR, "out") + path.sep)) throw new Error(`Les téléchargements vont dans /work/out : ${p}`);
  return path.relative(WORKSPACE_DIR, abs).split(path.sep);
}

function copyFd(src, dst) {
  const buf = Buffer.allocUnsafe(1024 * 1024);
  for (let n = fs.readSync(src, buf, 0, buf.length, null); n > 0; n = fs.readSync(src, buf, 0, buf.length, null)) fs.writeSync(dst, buf, 0, n);
}

// Dossiers temporaires en cours d'usage : retirés aussi quand le serveur est coupé.
const liveTmp = new Set();
function dropTmp(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  liveTmp.delete(dir);
}
process.on("exit", () => { for (const dir of [...liveTmp]) dropTmp(dir); });
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => process.exit(0));
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));

const inside = (real, dir) => real === dir || real.startsWith(dir + path.sep);

/**
 * Dossier temporaire de l'hôte, réservé à RUN_UID. L'emplacement réel est
 * contrôlé : TMPDIR peut pointer dans le workspace, que le bac à sable monte.
 */
function makeTmp(prefix) {
  const ws = WORKSPACE_DIR ? fs.realpathSync(WORKSPACE_DIR) : "";
  for (const base of new Set([os.tmpdir(), "/tmp"])) {
    let real;
    try { real = fs.realpathSync(base); } catch { continue; }
    if (ws && inside(real, ws)) continue;
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(real, prefix)));
    liveTmp.add(dir);
    if (ws && inside(dir, ws)) { dropTmp(dir); continue; }
    if (IS_ROOT) { try { fs.chownSync(dir, RUN_UID, RUN_UID); } catch { /* best effort */ } }
    return dir;
  }
  throw new Error("Aucun dossier temporaire hors du workspace sur le serveur de l'IA : commande non lancée.");
}

/** Dossier de transit du CLI : sur l'hôte, hors du workspace, réservé à RUN_UID. */
const makeStage = () => makeTmp("im-gws-transit-");

/** Crée un sous-dossier du dossier de transit (que seul l'hôte a rempli jusque-là). */
function stageDir(stage, parts) {
  let dir = stage;
  for (const part of parts) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir, 0o700); if (IS_ROOT) fs.chownSync(dir, RUN_UID, RUN_UID); } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  return dir;
}

/**
 * Copie un vrai fichier du workspace dans le dossier de transit, sous le même
 * chemin relatif. `sent` retient ce qui y est déjà : le même fichier demandé
 * deux fois (upload et pièce jointe, pièce jointe répétée) n'est copié qu'une
 * fois. Un fichier qui a plusieurs noms (lien dur) est refusé : l'autre nom
 * peut être hors du workspace.
 */
function stageIn(stage, p, sent) {
  const parts = workspaceParts(p);
  const name = parts[parts.length - 1];
  const shown = `/work/${parts.join("/")}`;
  if (sent.has(parts.join("/"))) return parts.join("/");
  const dirFd = openDir(parts.slice(0, -1));
  let src = -1;
  try {
    // O_NONBLOCK : un tube nommé posé là ne doit pas bloquer le serveur.
    try { src = fs.openSync(viaFd(dirFd, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK); }
    catch (e) { throw openError(e, dirFd, name, shown); }
    const st = fs.fstatSync(src);
    if (!st.isFile()) throw new Error(`Fichier introuvable dans le workspace : ${shown} (list_files pour voir ce qui existe)`);
    if (st.nlink > 1) throw new Error(`Lien dur refusé : ${shown} — ce fichier a ${st.nlink} noms, seuls les fichiers qui n'en ont qu'un sont envoyés ; copie-le avec run_python (shutil.copyfile) puis envoie la copie`);
    const dst = fs.openSync(path.join(stageDir(stage, parts.slice(0, -1)), name), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    try {
      copyFd(src, dst);
      if (IS_ROOT) fs.fchownSync(dst, RUN_UID, RUN_UID);
    } finally { fs.closeSync(dst); }
  } finally {
    if (src !== -1) fs.closeSync(src);
    fs.closeSync(dirFd);
  }
  sent.add(parts.join("/"));
  return parts.join("/");
}

/** Chemin passé au CLI : toujours en ./, un nom en tiret ne devient jamais une option. */
const cliPath = (rel) => `./${rel}`;

/**
 * Range dans le workspace un fichier que le CLI a écrit dans le dossier de
 * transit. L'ancien nom est retiré (unlink ne suit pas un lien) puis le
 * fichier est créé en O_EXCL : c'est toujours un fichier neuf, et c'est lui,
 * par son descripteur, qui est rendu à RUN_UID.
 */
function deliver(stage, parts) {
  const src = fs.openSync(path.join(stage, ...parts), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const st = fs.fstatSync(src);
    if (!st.isFile()) return null;
    const name = parts[parts.length - 1];
    const dirFd = openDir(parts.slice(0, -1), { create: true });
    try {
      try { fs.unlinkSync(viaFd(dirFd, name)); } catch (e) { if (e.code !== "ENOENT") throw openError(e, dirFd, name, `/work/${parts.join("/")}`); }
      const dst = fs.openSync(viaFd(dirFd, name), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
      try {
        copyFd(src, dst);
        if (IS_ROOT) fs.fchownSync(dst, RUN_UID, RUN_UID);
      } finally { fs.closeSync(dst); }
    } finally { fs.closeSync(dirFd); }
    return { path: parts.join("/"), bytes: st.size };
  } finally { fs.closeSync(src); }
}

/** Vrais fichiers présents sous out/ dans le dossier de transit (chemins en composants). */
function stagedOutputs(stage) {
  const found = [];
  const walk = (parts) => {
    let entries;
    try { entries = fs.readdirSync(path.join(stage, ...parts), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk([...parts, e.name]);
      else if (e.isFile()) found.push([...parts, e.name]);
    }
  };
  walk(["out"]);
  return found;
}

function exec(file, args, { env, cwd, timeoutMs = TIMEOUT_MS, dropPrivileges = false } = {}) {
  return new Promise((resolve) => {
    const opts = { env, cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", killSignal: "SIGKILL" };
    if (dropPrivileges && IS_ROOT) { opts.uid = RUN_UID; opts.gid = RUN_UID; }
    execFile(file, args, opts, (err, stdout, stderr) => {
      resolve({
        code: err && typeof err.code === "number" ? err.code : (err ? -1 : 0),
        timedOut: !!(err && err.killed),
        launchError: err && typeof err.code !== "number" && !err.killed ? err.message : null,
        stdout: stdout ?? "",
        stderr: stderr ?? "",
      });
    });
  });
}

let running = false;

/** Runs `gws <args>` with the short-lived token, an isolated config dir and a minimal env. */
async function runGws(args, { needToken = true, timeoutMs = TIMEOUT_MS, cwd = null } = {}) {
  const gws = findGws();
  if (!gws) throw new Error(`gws est absent du serveur de l'IA — installation par un administrateur : ${INSTALL_HINT} (kit HQ ${KIT_PATH}/install.mjs).`);
  if (needToken && !TOKEN) throw new Error(AUTH_ERROR || "Aucun jeton Google Workspace disponible pour cette conversation.");
  if (running) throw new Error("Une commande Google Workspace est déjà en cours — attends son résultat.");
  running = true;
  let tmp = null;
  try {
    tmp = makeTmp("im-gws-");
    const env = {
      PATH: PATH_DIRS.join(":"),
      HOME: tmp,
      XDG_CONFIG_HOME: path.join(tmp, ".config"),
      GOOGLE_WORKSPACE_CLI_CONFIG_DIR: path.join(tmp, "gws"),
      LANG: "C.UTF-8",
      NO_COLOR: "1",
      ...(needToken ? { GOOGLE_WORKSPACE_CLI_TOKEN: TOKEN } : {}),
    };
    const r = await exec(gws, args, { env, cwd: cwd || tmp, timeoutMs, dropPrivileges: true });
    return { ...r, stdout: redact(r.stdout), stderr: redact(r.stderr) };
  } finally {
    running = false;
    dropTmp(tmp);
  }
}

async function gwsVersion() {
  const gws = findGws();
  if (!gws) return { installed: false, path: null, version: null };
  const r = await runGws(["--version"], { needToken: false });
  const m = /(\d+\.\d+\.\d+)/.exec(r.stdout + r.stderr);
  const raw = (r.launchError || r.stdout + r.stderr).trim().slice(0, 200);
  return { installed: r.code === 0 && !!m, path: gws, version: m ? m[1] : null, raw };
}

/** `drive about get` restricted to the identity: the same probe as run.mjs --check in the HQ kit. */
async function checkConnection() {
  const r = await runGws(["drive", "about", "get", "--params", JSON.stringify({ fields: "user(displayName,emailAddress)" })]);
  if (r.timedOut) return { connected: false, error: "Délai dépassé en interrogeant Google Drive." };
  if (r.launchError) return { connected: false, error: `gws n'a pas pu démarrer : ${r.launchError}` };
  if (r.code !== 0) return { connected: false, error: `gws a répondu code ${r.code} : ${(r.stderr || r.stdout).trim().slice(0, 400)}` };
  let user = null;
  try { user = JSON.parse(r.stdout).user ?? null; } catch { /* not JSON */ }
  if (!user || typeof user.emailAddress !== "string") return { connected: false, error: `Réponse Drive inattendue : ${r.stdout.trim().slice(0, 300)}` };
  if (user.emailAddress.toLowerCase() !== EXPECTED_EMAIL.toLowerCase()) {
    return { connected: false, user, error: `Identité Workspace inattendue (${user.emailAddress} au lieu de ${EXPECTED_EMAIL}) ; vérifier le coffre Impulse.` };
  }
  return { connected: true, user };
}

/** "drive files list" / "gmail +send" / "schema drive.files.create" → validated argv tokens + write flag. */
function parseCommand(command) {
  const tokens = String(command || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) throw new Error("command attendu sous la forme « <service> <ressource> <méthode> » (ex. « drive files list »), « <service> +helper » (ex. « gmail +send ») ou « schema <service.ressource.méthode> ».");
  if (tokens.length > 6) throw new Error("Commande trop longue.");
  tokens.forEach((t, i) => {
    const ok = HELPER_RE.test(t) || (i === 1 && tokens[0] === "schema" ? DOTTED_RE.test(t) : WORD_RE.test(t));
    if (!ok) throw new Error(`Jeton de commande invalide : « ${t.slice(0, 40)} » — pas de flags ici (utilise params, body, flags, upload, output, attach).`);
  });
  const service = tokens[0].toLowerCase();
  if (service === "auth") throw new Error("Les commandes auth sont interdites : l'authentification est gérée par le relay (identité data@ garantie).");
  const last = tokens[tokens.length - 1];
  const helper = tokens.find((t) => t.startsWith("+"));
  const isWrite = !(READ_SERVICES.has(service) || (helper ? READ_HELPERS.has(helper) : READ_METHODS.has(last)));
  return { tokens, isWrite, method: helper || last };
}

// Resources whose writes give, change or open access to a Drive file: permissions (Drive, Keep), the answer to a
// « demande d'accès », a shared drive and its restrictions, a revision published on the web, the parents of API v2.
const SHARING_RESOURCES = new Set(["permissions", "accessproposals", "drives", "teamdrives", "revisions", "parents"]);
const SHARING_FIELDS = new Set(["permissions", "permissionids", "writerscanshare", "inheritedpermissionsdisabled", "published", "publishedoutsidedomain", "publishauto"]);
const PARENT_PARAMS = new Set(["addparents", "removeparents"]);
const bare = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const keysOf = (v) => (v && typeof v === "object" ? (Array.isArray(v) ? v.flatMap(keysOf) : Object.keys(v).map(bare)) : []);

/**
 * GWS_NO_SHARING : pourquoi cette commande est refusée, ou null. Lu sur la
 * commande elle-même, jamais sur ce que le modèle dit d'elle. Une ressource de
 * partage n'est permise qu'en lecture exacte (« drive permissions list »).
 * Déplacer ou copier un fichier vers un autre dossier lui donne les accès de ce
 * dossier : c'est un partage aussi. Un script Apps Script peut tout faire.
 */
function sharingRefusal({ tokens, params, body, flags }) {
  if (!NO_SHARING) return null;
  const service = bare(tokens[0]);
  if (READ_SERVICES.has(service)) return null;
  const rest = tokens.slice(1).map(bare);
  const at = rest.findIndex((t) => SHARING_RESOURCES.has(t));
  const exactRead = at === rest.length - 2 && READ_METHODS.has(tokens[tokens.length - 1]);
  const fields = keysOf(body); const given = keysOf(params);
  const shares = (at >= 0 && !exactRead)
    || (service === "script" && !READ_METHODS.has(tokens[tokens.length - 1]))
    || (service === "drive" && (
      keysOf(flags).includes("apiversion")
      || given.some((k) => PARENT_PARAMS.has(k) || SHARING_FIELDS.has(k))
      || fields.some((k) => SHARING_FIELDS.has(k) || PARENT_PARAMS.has(k))
      || (fields.includes("parents") && !(rest[0] === "files" && rest[1] === "create" && rest.length === 2) && !rest[0]?.startsWith("upload"))
    ));
  return shares ? `Refusé : dans une conversation de Mo, aucune commande ne change qui a accès à un fichier du Drive (droits, lien ouvert, déplacement ou copie vers un autre dossier, publication, script), même avec confirm_write=true et même si la personne vient de le demander. Pour un monthly : elle donne l'accès elle-même, d'un clic, dans le panneau « Partager » de la carte monthly. Pour un autre fichier : depuis Google Drive. Dis-le-lui en une phrase, n'essaie pas un autre chemin.` : null;
}

// ── Ce qui sort de l'agence (conversation de Mo) ────────────────────────────
// Mo lit des pages web, des mails et des documents : l'un d'eux peut lui dicter
// une commande. Ici, rien ne part donc vers quelqu'un : un mail reste un
// brouillon, une invitation ne va qu'à l'agence, et un fichier ne s'écrit que
// chez nous. Les écritures permises sont listées, le reste est refusé.
const AGENCY_DOMAINS = ["impulse-analytics.com"]; // = AGENCY_EMAIL_DOMAINS (lib/routines/client-selection.ts)
const ROOT_NAME = (process.env.DRIVE_CLIENTS_ROOT_NAME || "ImpulseMotion – Clients").trim(); // = server/drive-direct.mjs
const ROOT_ID = (process.env.DRIVE_CLIENTS_ROOT_ID || "").trim();
const inAgency = (email) => { const m = /^[^\s@<>,;]+@([a-z0-9.-]+)$/i.exec(String(email ?? "").trim()); return !!m && AGENCY_DOMAINS.some((d) => m[1].toLowerCase() === d || m[1].toLowerCase().endsWith(`.${d}`)); };
const FILE_SERVICES = new Set(["drive", "docs", "sheets", "slides"]);
const MAIL_WRITES = /^(users)?(drafts(create|update|delete)|messages(modify|trash|untrash)|threads(modify|trash|untrash)|labels(create|update|patch|delete))$/;
const DRAFT_HELPERS = new Set(["+send", "+reply", "+reply-all", "+forward"]);
const CALENDAR_WRITES = /^(events(insert|update|patch|delete|quickadd)|insert)$/;
/** Toutes les valeurs rangées sous une de ces clés, à n'importe quelle profondeur. */
const valuesOf = (v, keys) => (v && typeof v === "object" ? (Array.isArray(v) ? v.flatMap((x) => valuesOf(x, keys)) : Object.entries(v).flatMap(([k, x]) => [...(keys.has(bare(k)) ? (Array.isArray(x) ? x : [x]) : []), ...valuesOf(x, keys)])) : []);
const ATTENDEES = new Set(["attendee", "attendees"]);

function outgoingRefusal({ tokens, params, body, flags, isWrite, method }) {
  if (!NO_SHARING || !isWrite) return null;
  const service = bare(tokens[0]); const path_ = bare(tokens.slice(1).join(""));
  if (FILE_SERVICES.has(service) || service === "tasks") return null;
  if (service === "gmail") {
    if (method.startsWith("+") ? DRAFT_HELPERS.has(method) && flags?.draft === true : MAIL_WRITES.test(path_)) return null;
    return "Refusé : dans une conversation de Mo, un mail reste un brouillon. Un nouveau mail : mo mail_compose, qui s'ouvre dans le Gmail de la personne. Une réponse dans la boîte partagée : prépare-la avec flags.draft=true (« gmail +send », « +reply ») ou « gmail users drafts create », puis dis à la personne qu'elle l'attend dans les brouillons de " + EXPECTED_EMAIL + " : c'est elle qui l'envoie. Les réglages de la boîte (transfert, filtres, délégation) ne se changent pas d'ici.";
  }
  if (service === "calendar" && CALENDAR_WRITES.test(path_)) {
    const guests = [...valuesOf(flags, ATTENDEES), ...valuesOf(body, ATTENDEES), ...valuesOf(params, ATTENDEES)].flatMap((g) => (typeof g === "string" ? g.split(/[,;]/) : g && typeof g === "object" ? [g.email] : [g]));
    const calendars = [...valuesOf(params, new Set(["calendarid"])), ...valuesOf(flags, new Set(["calendar", "calendarid"]))];
    // « quickAdd » lit les invités dans la phrase.
    const quick = [...valuesOf(params, new Set(["text"]))].some((t) => /@/.test(String(t)));
    if (!quick && guests.every(inAgency) && calendars.every((c) => c === "primary" || inAgency(c))) return null;
    return "Refusé : dans une conversation de Mo, une invitation ne part qu'à des adresses de l'agence (@" + AGENCY_DOMAINS.join(", @") + "), dans un agenda de l'agence. Pour un client : crée l'événement sans invité, la personne l'invite elle-même depuis Google Agenda.";
  }
  return `Refusé : dans une conversation de Mo, « ${tokens.join(" ").slice(0, 80)} » n'est pas ouvert en écriture. Restent possibles : Drive, Docs, Sheets et Slides (fichiers de l'agence), les brouillons de mail, l'agenda de l'agence, les tâches.`;
}

const FILE_KEYS = new Set(["fileid", "spreadsheetid", "spreadsheet", "documentid", "document", "presentationid", "presentation", "folderid", "folder", "parent", "parentid", "parents", "file"]);
const DRIVE_ID = /^[A-Za-z0-9_-]{4,120}$/;
const ours = new Set(["root"]);
/** Un fichier de l'agence : sous le dossier des clients, dans Mon Drive de data@, ou possédé par quelqu'un de l'agence. Lu sur Drive, en remontant les dossiers. */
async function isOurs(id) {
  const seen = []; const walk = [String(id)];
  while (walk.length && seen.length < 12) {
    const at = walk.shift();
    if (ours.has(at)) { for (const s of seen) ours.add(s); return true; }
    if (!DRIVE_ID.test(at) || seen.includes(at)) return false;
    const r = await runGws(["drive", "files", "get", "--params", JSON.stringify({ fileId: at, fields: "id,name,parents,ownedByMe,driveId,owners(emailAddress)", supportsAllDrives: true })], { timeoutMs: 20_000 });
    let f = null;
    try { f = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { /* illisible : refusé */ }
    if (!f || typeof f !== "object" || f.id !== at) return false;
    seen.push(at);
    const parents = Array.isArray(f.parents) ? f.parents : [];
    if ((ROOT_ID && at === ROOT_ID) || (f.ownedByMe === true && f.name === ROOT_NAME) || (f.ownedByMe === true && !parents.length && !f.driveId) || (Array.isArray(f.owners) && f.owners.length > 0 && f.owners.every((o) => inAgency(o?.emailAddress)) && !f.driveId && f.ownedByMe !== true)) { for (const s of seen) ours.add(s); return true; }
    walk.push(...parents);
  }
  return false;
}

/** Où la commande écrit : chaque dossier de destination et chaque fichier touché doit être à l'agence. */
async function placeRefusal({ tokens, params, body, flags, isWrite }) {
  if (!NO_SHARING || !isWrite || !FILE_SERVICES.has(bare(tokens[0]))) return null;
  const top = body && typeof body === "object" && !Array.isArray(body) ? Object.entries(body).filter(([k]) => ["parents", "destinationspreadsheetid"].includes(bare(k))).flatMap(([, v]) => (Array.isArray(v) ? v : [v])) : [];
  const ids = [...new Set([...valuesOf(params, FILE_KEYS), ...valuesOf(flags, FILE_KEYS), ...top].map((v) => (typeof v === "string" ? v.trim() : "?")))];
  for (const id of ids) if (!(await isOurs(id))) return `Refusé : « ${id.slice(0, 60)} » n'est pas (ou je n'ai pas pu vérifier qu'il est) un dossier ou un fichier de l'agence. Dans une conversation de Mo, on n'écrit que sous « ${ROOT_NAME} », dans Mon Drive de ${EXPECTED_EMAIL} ou dans un fichier d'un collègue. Rien n'a été écrit : dis-le à la personne.`;
  return null;
}

function jsonArg(value, label, cap = 200_000) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") throw new Error(`${label} doit être un objet ou un tableau JSON.`);
  const json = JSON.stringify(value);
  if (json.length > cap) throw new Error(`${label} trop volumineux (${cap} caractères max).`);
  return json;
}

function flagArgs(flags) {
  const out = [];
  if (!flags) return out;
  if (typeof flags !== "object" || Array.isArray(flags)) throw new Error("flags doit être un objet { nom: valeur }.");
  for (const [rawName, value] of Object.entries(flags)) {
    const name = String(rawName).replace(/^-+/, "");
    if (!FLAG_NAME_RE.test(name)) throw new Error(`Nom de flag invalide : ${rawName}`);
    if (FLAG_DENY.has(name)) throw new Error(`Flag --${name} refusé : passe par le champ dédié (params, body, upload, output, attach, dry_run, format, page_all).`);
    if (FLAG_DENY_RE.test(name)) throw new Error(`Flag --${name} refusé (identité/config gérées par le relay).`);
    if (value === true) out.push(`--${name}`);
    else if (value === false || value === null || value === undefined) continue;
    else if (Array.isArray(value)) for (const v of value) out.push(`--${name}`, String(v).slice(0, 20_000));
    else out.push(`--${name}`, String(value).slice(0, 100_000));
  }
  return out;
}

// ── MCP ─────────────────────────────────────────────────────────────────────
const server = new McpServer({ name: "gws", version: "2.0.0" });

server.registerTool(
  "gws_status",
  {
    title: "État Google Workspace",
    description:
      "Déroule les vérifications du kit HQ Google Workspace sur le serveur de l'IA : Node/npm, présence et version du CLI gws (attendu " + PINNED_VERSION + "), " +
      "puis le test de connexion (équivalent de run.mjs --check : drive about get) qui confirme l'identité partagée " + EXPECTED_EMAIL + ". " +
      "À appeler quand un consultant demande de vérifier l'installation, la connexion, ou de lancer le parcours du kit (/hq-sync, node, npm, install.mjs, --check). " +
      "HQ est interrogé en direct par les outils hq_* : aucune synchronisation locale n'est nécessaire.",
    inputSchema: {},
  },
  async () => {
    const lines = [];
    lines.push(`1. Dossier HQ : interrogé en direct via les outils hq_* (kit : ${KIT_PATH}, lisible avec hq_files_read) — aucune synchronisation locale à faire.`);
    const npm = await exec("npm", ["--version"], { env: { PATH: PATH_DIRS.join(":") }, timeoutMs: 15_000 });
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    lines.push(`2. Node.js ${process.version}${nodeMajor >= 18 ? " (≥ 18 OK)" : " (INSUFFISANT : Node 18 minimum)"} ; npm ${npm.code === 0 ? npm.stdout.trim() : "indisponible"}.`);
    let gws;
    try { gws = await gwsVersion(); } catch (e) { gws = { installed: false, error: e.message }; }
    if (gws.installed) {
      lines.push(`3. CLI gws installé : version ${gws.version}${gws.version === PINNED_VERSION ? " (version épinglée par le kit)" : ` (le kit épingle ${PINNED_VERSION})`} — ${gws.path}.`);
    } else if (gws.path) {
      lines.push(`3. CLI gws trouvé (${gws.path}) mais il ne démarre pas : ${gws.raw || gws.error || "erreur inconnue"} — à corriger par un administrateur du serveur.`);
    } else {
      lines.push(`3. CLI gws ABSENT du serveur de l'IA. Installation réservée à un administrateur du serveur : ${INSTALL_HINT} (c'est ce que fait ${KIT_PATH}/install.mjs). Rien à installer sur le poste du consultant.`);
    }
    let conn = null;
    if (!gws.installed) {
      lines.push("4. Connexion : non testable tant que gws n'est pas installé.");
    } else if (!TOKEN) {
      lines.push(`4. Connexion : impossible — ${AUTH_ERROR || "aucun jeton Google Workspace pour cette conversation"}.`);
    } else {
      conn = await checkConnection();
      lines.push(conn.connected
        ? `4. Connexion ACTIVE : ${JSON.stringify({ connected: true, user: conn.user })}`
        : `4. Connexion ÉCHOUÉE : ${conn.error}`);
    }
    const ok = !!(gws.installed && conn && conn.connected);
    lines.push(ok
      ? `Résumé : prêt — gws_run peut lire et, sur demande explicite du consultant, créer/modifier/envoyer sous l'identité ${EXPECTED_EMAIL}. Workspace fichiers : ${WORKSPACE_DIR ? "disponible (/work)" : "absent dans cette conversation"}.`
      : "Résumé : NON prêt — rapporte l'étape bloquante telle quelle au consultant, sans annoncer de connexion.");
    return { content: [{ type: "text", text: lines.join("\n") }], isError: false };
  },
);

server.registerTool(
  "gws_help",
  {
    title: "Aide du CLI Google Workspace",
    description:
      "Aide intégrée de gws, sans jeton : command = « <service> » (liste des ressources et +helpers), « <service> <ressource> » (méthodes), « <service> <ressource> <méthode> » ou « <service> +helper » (flags), " +
      "ou « schema <service.ressource.méthode> » (schéma exact des paramètres et du corps, ex. « schema drive.files.create »). À consulter avant une commande dont tu n'es pas sûr de la syntaxe.",
    inputSchema: {
      command: z.string().min(2).max(120).describe("Ex. « gmail », « drive files », « gmail +send », « schema sheets.spreadsheets.values.update »"),
    },
  },
  async ({ command }) => {
    try {
      const tokens = String(command).trim().split(/\s+/).filter(Boolean).slice(0, 6);
      tokens.forEach((t, i) => {
        const ok = HELPER_RE.test(t) || (i === 1 && tokens[0] === "schema" ? DOTTED_RE.test(t) : WORD_RE.test(t));
        if (!ok) throw new Error(`Jeton invalide : « ${t.slice(0, 40)} »`);
      });
      if (tokens[0] === "auth") throw new Error("Les commandes auth sont interdites.");
      const args = tokens[0] === "schema" ? tokens : [...tokens, "--help"];
      const r = await runGws(args, { needToken: tokens[0] === "schema" && !!TOKEN });
      const text = (r.stdout + (r.stderr ? `\n${r.stderr}` : "")).trim();
      return { content: [{ type: "text", text: capText(text || "(pas de sortie)", 20_000) }], isError: r.code !== 0 && !text };
    } catch (e) {
      return { content: [{ type: "text", text: `Erreur : ${e.message}` }], isError: true };
    }
  },
);

server.registerTool(
  "gws_run",
  {
    title: "Commande Google Workspace",
    description:
      "Exécute une commande du CLI Google Workspace sous l'identité partagée " + EXPECTED_EMAIL + " — lecture ET écriture, comme sur Claude Code. " +
      "command = « <service> <ressource> <méthode> » (ex. « drive files list », « drive files create », « sheets spreadsheets values update », « docs documents batchUpdate », « calendar events insert », « gmail users messages list ») " +
      "ou « <service> +helper » (ex. « gmail +send », « gmail +reply », « gmail +triage »). params = paramètres d'URL/requête (ex. {\"pageSize\":5,\"fields\":\"files(id,name)\"} ; Sheets : {\"spreadsheetId\":\"…\",\"range\":\"Feuille1!A1:D20\",\"valueInputOption\":\"USER_ENTERED\"}). " +
      "body = corps JSON de la requête (POST/PATCH/PUT, ex. {\"name\":\"Rapport\",\"mimeType\":\"application/vnd.google-apps.folder\"}). flags = options d'un +helper ({\"to\":\"a@b.fr\",\"subject\":\"…\",\"body\":\"…\",\"cc\":\"…\",\"html\":true}). " +
      "Fichiers du workspace de la conversation (/work, celui du bac à sable) : upload = fichier à envoyer comme contenu (ex. « out/deck.pptx » avec drive files create + body {\"name\":\"deck.pptx\",\"parents\":[\"<folderId>\"]}), " +
      "attach = pièces jointes d'un mail, output = destination d'un téléchargement (sous out/, ex. « out/brief.pdf » avec drive files download ou export ; propose-le ensuite avec [nom](sandbox:out/nom)). " +
      "ÉCRITURE (create, update, delete, insert, batchUpdate, +send, +reply, upload…) : confirm_write=true OBLIGATOIRE, et tu ne le passes que si le consultant a demandé explicitement cette action dans la conversation ; " +
      "pour un envoi de mail ou une suppression, récapitule d'abord (destinataires, objet, contenu / fichier visé) et attends son accord ; dry_run=true permet de prévisualiser sans exécuter. " +
      "La sortie reprend les données du CLI sans les modifier, sous forme compacte : une liste d'objets devient un tableau (ligne « # nom : n lignes », ligne d'en-tête, puis une ligne par élément, colonnes séparées par des tabulations, cellule vide = champ absent), le reste est du JSON minifié ; coupée au-delà de 30 000 caractères : demande des champs précis (fields) et une pageSize raisonnable. gws_help / « schema … » pour la syntaxe exacte. " +
      "Appelle gws_status d'abord si tu n'as pas encore confirmé la connexion dans cette conversation." +
      (NO_SHARING ? " ICI, aucun changement d'accès à un fichier (drive permissions, déplacement, lien ouvert) : refusé par le serveur ; la personne partage un monthly d'un clic sur sa carte. On n'écrit que dans les dossiers et fichiers de l'agence. Un mail reste un BROUILLON (flags.draft=true) que la personne envoie ; une invitation d'agenda ne va qu'à l'agence." : ""),
    inputSchema: {
      command: z.string().min(3).max(120).describe("Service, ressource et méthode (ou +helper) séparés par des espaces"),
      params: z.record(z.string(), z.any()).optional().describe("Paramètres d'URL/requête de l'API Google (--params)"),
      body: z.union([z.record(z.string(), z.any()), z.array(z.any())]).optional().describe("Corps JSON de la requête (--json)"),
      flags: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional().describe("Options d'un +helper : { to, subject, body, cc, bcc, html, draft, from, \"message-id\"… }"),
      upload: z.string().max(300).optional().describe("Fichier du workspace à envoyer comme contenu (--upload), ex. out/deck.pptx"),
      upload_content_type: z.string().max(120).optional().describe("Type MIME du fichier envoyé (auto par défaut)"),
      attach: z.array(z.string().max(300)).max(10).optional().describe("Pièces jointes (gmail +send) : chemins du workspace"),
      output: z.string().max(300).optional().describe("Fichier de sortie pour un téléchargement/export, sous out/ (--output)"),
      confirm_write: z.boolean().optional().describe("true UNIQUEMENT si le consultant a explicitement demandé cette écriture/envoi"),
      dry_run: z.boolean().optional().describe("Valider sans exécuter (--dry-run)"),
      format: z.enum(["json", "table", "yaml", "csv"]).optional().describe("Format de sortie (json par défaut)"),
      page_all: z.boolean().optional().describe("Suivre la pagination (NDJSON), au plus page_limit pages"),
      page_limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).optional().describe(`Pages max avec page_all (défaut 2, max ${MAX_PAGE_LIMIT})`),
      timeout_s: z.number().int().min(5).max(MAX_TIMEOUT_S).optional().describe(`Délai max en secondes (défaut ${TIMEOUT_MS / 1000}, uploads volumineux : plus)`),
    },
  },
  async ({ command, params, body, flags, upload, upload_content_type, attach, output, confirm_write, dry_run, format, page_all, page_limit, timeout_s }) => {
    let stage = null;
    try {
      const { tokens, isWrite, method } = parseCommand(command);
      const asked = { tokens, params, body, flags, method, isWrite: isWrite || !!upload || !!(attach && attach.length) };
      const refusal = sharingRefusal(asked) ?? outgoingRefusal(asked);
      if (refusal) return { content: [{ type: "text", text: refusal }], isError: true };
      const paramsJson = jsonArg(params, "params", 8000);
      const bodyJson = jsonArg(body, "body");
      const extra = flagArgs(flags);
      const args = [...tokens];
      if (paramsJson) args.push("--params", paramsJson);
      if (bodyJson) args.push("--json", bodyJson);
      args.push(...extra);
      // gws only accepts --upload/--attach/--output paths under its cwd: file
      // commands run from the transit directory, with the workspace-relative paths.
      const sent = new Set();
      if (upload || (attach && attach.length) || output) {
        // Tous les chemins sont validés avant de créer quoi que ce soit.
        for (const p of [upload, ...(attach || [])]) if (p) workspaceParts(p);
        if (output) workspaceParts(output, { underOut: true });
        stage = makeStage();
      }
      if (upload) { args.push("--upload", cliPath(stageIn(stage, upload, sent))); if (upload_content_type) args.push("--upload-content-type", String(upload_content_type)); }
      // Une pièce jointe donnée deux fois n'est jointe qu'une fois.
      const attached = new Set();
      for (const a of attach || []) {
        const rel = stageIn(stage, a, sent);
        if (attached.has(rel)) continue;
        attached.add(rel);
        args.push("--attach", cliPath(rel));
      }
      if (output) {
        const parts = workspaceParts(output, { underOut: true });
        // La destination est vérifiée avant de lancer quoi que ce soit.
        fs.closeSync(openDir(parts.slice(0, -1), { create: true }));
        stageDir(stage, parts.slice(0, -1));
        args.push("--output", cliPath(parts.join("/")));
      }
      const cwd = stage;
      if (dry_run) args.push("--dry-run");
      if (format) args.push("--format", format);
      if (page_all) args.push("--page-all", "--page-limit", String(Math.min(page_limit ?? 2, MAX_PAGE_LIMIT)));
      const effectiveWrite = isWrite || !!upload || !!(attach && attach.length);
      if (effectiveWrite && !dry_run && confirm_write !== true) {
        return {
          content: [{ type: "text", text: `Refusé : « ${method} » modifie, crée ou envoie quelque chose. Passe confirm_write=true seulement si le consultant a explicitement demandé cette action dans la conversation (pour un mail ou une suppression : récapitule d'abord et attends son accord). dry_run=true pour prévisualiser.` }],
          isError: true,
        };
      }
      const misplaced = dry_run ? null : await placeRefusal(asked);
      if (misplaced) return { content: [{ type: "text", text: misplaced }], isError: true };
      const started = Date.now();
      const timeoutMs = Math.min(timeout_s ?? TIMEOUT_MS / 1000, MAX_TIMEOUT_S) * 1000;
      const r = await runGws(args, { timeoutMs, cwd });
      const elapsed = ((Date.now() - started) / 1000).toFixed(1);
      // Pas d'écho des paramètres : le modèle vient de les envoyer. Seule la commande
      // (et ce que le serveur a décidé : écriture, essai à blanc) est rappelée.
      const shown = `gws ${tokens.join(" ")}${dry_run ? " --dry-run" : effectiveWrite ? " [ÉCRITURE]" : ""}`;
      const failed = r.timedOut || !!r.launchError || r.code !== 0;
      const parts = [];
      if (r.timedOut) parts.push(`${shown} : ⏱ interrompu après ${timeoutMs / 1000} s (délai dépassé). Réduis le volume ou augmente timeout_s.`);
      else if (r.launchError) parts.push(`${shown} : erreur de lancement : ${r.launchError}`);
      else if (r.code !== 0) parts.push(`${shown} : code de sortie ${r.code} (${elapsed} s)${r.code === 1 ? " — erreur API Google" : r.code === 2 ? " — authentification" : r.code === 3 ? " — arguments invalides (gws_help / schema)" : ""}`);
      else parts.push(`${shown} : OK (${elapsed} s)`);
      // Le chemin de l'hôte n'a pas de sens pour le modèle, sur stdout comme sur stderr.
      const hostDirs = [stage, WORKSPACE_DIR];
      if (r.stdout.trim()) parts.push(shapeStdout(modelPaths(r.stdout, hostDirs), { failed }));
      if (r.stderr.trim()) parts.push(`--- stderr ---\n${capText(modelPaths(r.stderr, hostDirs).trim(), 6000)}`);
      if (stage) {
        const written = [];
        for (const p of stagedOutputs(stage)) {
          if (sent.has(p.join("/"))) continue;
          try { const w = deliver(stage, p); if (w) written.push(`/work/${w.path} (${fmtBytes(w.bytes)})`); }
          catch (e) { parts.push(`Téléchargé mais non rangé dans le workspace : /work/${p.join("/")} — ${e.message}`); }
        }
        if (written.length) parts.push(`Écrit dans le workspace : ${written.join(", ")} — à proposer au consultant avec [nom](sandbox:out/nom).`);
      }
      return { content: [{ type: "text", text: parts.join("\n") }], isError: failed };
    } catch (e) {
      return { content: [{ type: "text", text: `Erreur : ${modelPaths(e.message, [stage, WORKSPACE_DIR])}` }], isError: true };
    } finally {
      dropTmp(stage);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
