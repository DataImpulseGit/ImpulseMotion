/**
 * What Mo may do in HQ, tool by tool (spec v3, lot S1). Pure, no I/O.
 *
 * The HQ server offers everything the agency's owner account can do (94 tools
 * on 2026-12-03): secrets, messages, members, deployments, remote commands.
 * This table is the only door: a tool is `read` or `write` because it is
 * written here, everything else is closed — a tool HQ adds tomorrow included
 * (`classify` answers « unknown », which is refused like « closed »).
 *
 *   read   Mo runs it freely (server/hq-mo.mjs);
 *   write  additive or locked writes: prepared, shown, then sent once after
 *          the person's agreement (lib/mo/hq-write.ts on the app side);
 *   closed never, with the reason Mo gives.
 *
 * Only Mo uses this file. The other staff chats keep HQ_READ_TOOLS (relay.mjs).
 */

const SECRETS = "secrets et mots de passe";
const MESSAGES = "messages privés ou envoi à des personnes";
const RIGHTS = "droits, membres et comptes";
const DELETE = "suppression, retrait ou écrasement";
const DEPLOY = "déploiement";
const EXEC = "exécution de commandes, d'agents ou de skills sur un serveur";
const OUTSIDE = "applications externes reliées à HQ (hors des droits par client d'ImpulseMotion)";
const PERSONAL = "espace personnel du compte propriétaire";
const UNSURE = "effet non vérifié : fermé par prudence";

/** @type {Record<string, { access: "read" | "write" | "closed", why: string }>} */
export const HQ_TOOLS = {
  // ── Reading ──────────────────────────────────────────────────────────────
  search: { access: "read", why: "recherche dans toute la mémoire de l'agence" },
  fetch: { access: "read", why: "texte d'un résultat de recherche" },
  hq_context_grounding: { access: "read", why: "vue d'ensemble de HQ" },
  hq_companies_list: { access: "read", why: "sociétés visibles" },
  hq_content_get: { access: "read", why: "contenu d'un document" },
  hq_files_list: { access: "read", why: "fichiers d'un dossier" },
  hq_files_read: { access: "read", why: "texte d'un fichier" },
  hq_files_stat: { access: "read", why: "taille, date et version d'un fichier" },
  hq_knowledge_find: { access: "read", why: "recherche dans les connaissances" },
  hq_knowledge_get: { access: "read", why: "une connaissance" },
  hq_knowledge_list: { access: "read", why: "liste des connaissances" },
  hq_knowledge_map: { access: "read", why: "plan des connaissances" },
  hq_library_get: { access: "read", why: "un élément de la bibliothèque" },
  hq_library_search: { access: "read", why: "recherche dans la bibliothèque" },
  hq_policies_list: { access: "read", why: "règles de l'agence" },
  hq_policy_get: { access: "read", why: "une règle de l'agence" },
  hq_projects_list: { access: "read", why: "liste des projets (clients)" },
  hq_project_get: { access: "read", why: "un projet" },
  hq_project_status: { access: "read", why: "état d'un projet" },
  hq_skill_list: { access: "read", why: "liste des skills" },
  hq_skill_get: { access: "read", why: "texte complet d'un skill" },
  hq_skill_status: { access: "read", why: "état d'un skill" },
  hq_skill_improvements_list: { access: "read", why: "améliorations proposées sur un skill" },
  hq_work_mesh_get: { access: "read", why: "un travail en cours de l'équipe" },
  hq_work_mesh_list: { access: "read", why: "travaux en cours de l'équipe" },
  hq_work_mesh_unclaimed: { access: "read", why: "travaux sans responsable" },
  hq_ping: { access: "read", why: "HQ répond-il" },
  hq_version: { access: "read", why: "version de HQ" },
  hq_whoami: { access: "read", why: "identité utilisée" },

  // ── Writing, after the person's agreement ────────────────────────────────
  hq_project_journal_append: { access: "write", why: "ajoute une entrée datée au journal d'un projet" },
  hq_knowledge_capture: { access: "write", why: "ajoute une connaissance" },
  hq_skill_create: { access: "write", why: "crée un skill" },
  hq_skill_update: { access: "write", why: "met à jour un skill, refusé s'il a changé entre-temps" },
  hq_skill_improvement_post: { access: "write", why: "propose une amélioration en commentaire d'un skill" },
  hq_files_create: { access: "write", why: "crée un fichier dans un projet, jamais par-dessus un autre" },
  hq_files_update: { access: "write", why: "met à jour un fichier d'un projet, refusé s'il a changé entre-temps" },

  // ── Closed ───────────────────────────────────────────────────────────────
  hq_secrets_generate_link: { access: "closed", why: SECRETS },
  hq_secrets_list: { access: "closed", why: SECRETS },
  hq_secrets_sandbox: { access: "closed", why: `${SECRETS}, ${EXEC}` },
  hq_secrets_sandbox_status: { access: "closed", why: `${SECRETS}, ${EXEC}` },
  hq_secrets_schema: { access: "closed", why: SECRETS },
  hq_messages_channel_read: { access: "closed", why: MESSAGES },
  hq_messages_channel_send: { access: "closed", why: MESSAGES },
  hq_messages_channels: { access: "closed", why: MESSAGES },
  hq_messages_contacts: { access: "closed", why: MESSAGES },
  hq_messages_inbox: { access: "closed", why: MESSAGES },
  hq_messages_send: { access: "closed", why: MESSAGES },
  hq_messages_thread: { access: "closed", why: MESSAGES },
  hq_company_ping: { access: "closed", why: MESSAGES },
  hq_feedback: { access: "closed", why: MESSAGES },
  hq_skill_access_get: { access: "closed", why: RIGHTS },
  hq_skill_access_grant: { access: "closed", why: RIGHTS },
  hq_skill_access_revoke: { access: "closed", why: RIGHTS },
  hq_skill_access_set: { access: "closed", why: RIGHTS },
  hq_files_share: { access: "closed", why: RIGHTS },
  hq_team_invite: { access: "closed", why: RIGHTS },
  hq_company_create: { access: "closed", why: RIGHTS },
  hq_profile_update: { access: "closed", why: RIGHTS },
  hq_billing_setup: { access: "closed", why: RIGHTS },
  hq_billing_status: { access: "closed", why: RIGHTS },
  hq_setup_status: { access: "closed", why: RIGHTS },
  hq_files_delete: { access: "closed", why: DELETE },
  hq_files_restore: { access: "closed", why: DELETE },
  hq_files_write: { access: "closed", why: `${DELETE} (remplace un fichier sans vérifier sa version)` },
  hq_skill_improvement_withdraw: { access: "closed", why: DELETE },
  hq_skill_improvement_resolve: { access: "closed", why: DELETE },
  hq_skill_set_state: { access: "closed", why: `${DELETE} (retire un skill)` },
  hq_deploy_site: { access: "closed", why: DEPLOY },
  deploy_comments_list: { access: "closed", why: DEPLOY },
  deploy_comments_read: { access: "closed", why: DEPLOY },
  hq_agent_create: { access: "closed", why: EXEC },
  hq_agent_result: { access: "closed", why: EXEC },
  hq_agent_run: { access: "closed", why: EXEC },
  hq_agent_status: { access: "closed", why: EXEC },
  hq_agent_wake_webhook_clear: { access: "closed", why: EXEC },
  hq_agent_wake_webhook_set: { access: "closed", why: EXEC },
  hq_agent_wake_webhook_status: { access: "closed", why: EXEC },
  hq_agents_list: { access: "closed", why: EXEC },
  hq_exec_check: { access: "closed", why: EXEC },
  hq_skill_run: { access: "closed", why: EXEC },
  hq_integrations_call: { access: "closed", why: OUTSIDE },
  hq_integrations_catalog: { access: "closed", why: OUTSIDE },
  hq_integrations_connect: { access: "closed", why: OUTSIDE },
  hq_integrations_discover: { access: "closed", why: OUTSIDE },
  hq_integrations_list: { access: "closed", why: OUTSIDE },
  hq_integrations_read: { access: "closed", why: OUTSIDE },
  hq_integrations_status: { access: "closed", why: OUTSIDE },
  hq_personal_capture: { access: "closed", why: PERSONAL },
  hq_personal_files_list: { access: "closed", why: PERSONAL },
  hq_personal_files_read: { access: "closed", why: PERSONAL },
  hq_knowledge_file: { access: "closed", why: UNSURE },
  hq_library_add: { access: "closed", why: UNSURE },
  hq_library_link: { access: "closed", why: UNSURE },
  hq_skill_tags_set: { access: "closed", why: UNSURE },
};

const namesOf = (access) => Object.keys(HQ_TOOLS).filter((n) => HQ_TOOLS[n].access === access).sort();
export const MO_HQ_READ_TOOLS = namesOf("read");
export const MO_HQ_WRITE_TOOLS = namesOf("write");

/** @param {unknown} tool @returns {{ access: "read" | "write" | "closed" | "unknown", why: string }} */
export function classify(tool) {
  if (typeof tool === "string" && Object.hasOwn(HQ_TOOLS, tool)) return HQ_TOOLS[tool];
  return { access: "unknown", why: "outil inconnu de la liste ouverte" };
}

export class HqRefused extends Error {
  constructor(message) { super(message); this.name = "HqRefused"; }
}

// A path segment Mo never opens, even for reading: where the vault keeps its settings and keys.
const CLOSED_SEGMENT = /^(?:\.\.?|settings|secrets?|credentials?(?:\..*)?|\.env.*|.*\.(?:pem|key|p12|pfx)|id_rsa.*|.*(?:oauth|token|service[-_]?account).*\.json)$/i;

/** A relative path of the agency's vault, or null when it leaves it or touches its secrets. @param {unknown} raw */
export function safeHqPath(raw) {
  if (typeof raw !== "string") return null;
  let path = raw.trim();
  if (!path || path.length > 400 || /[\u0000-\u001f\\%]/.test(path) || path.startsWith("/") || /^[a-z]+:/i.test(path)) return null;
  path = path.replace(/\/+$/, "");
  const parts = path.split("/");
  return parts.some((p) => !p || CLOSED_SEGMENT.test(p.trim())) ? null : path;
}

// Files Mo may create or change: inside a project's folder, text only (a skill goes through hq_skill_*).
const WRITABLE_FILE = /^projects\/[a-z0-9][a-z0-9-]{0,79}\/(?:[A-Za-z0-9À-ÿ._ -]{1,80}\/){0,6}[A-Za-z0-9À-ÿ._ -]{1,80}\.(?:md|txt|csv|ya?ml|json)$/;

/**
 * The vault (`v`) and the path (`u`) an id of `search` / `fetch` points to:
 * base64url JSON, checked on recorded answers. Null when it cannot be read —
 * then it is refused, not trusted.
 * @param {unknown} id
 */
export function decodeHqId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,2000}={0,2}$/.test(id)) return null;
  try {
    const o = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    return o && typeof o.v === "string" && typeof o.u === "string" ? { vault: o.v, path: o.u } : null;
  } catch { return null; }
}

/** A search result Mo may see: in a company's vault (never the owner's personal one), on an open path. @param {unknown} id @param {string | null} companyUid */
export function openHqId(id, companyUid = null) {
  const at = decodeHqId(id);
  if (!at || !at.vault.startsWith("cmp_")) return false;
  if (companyUid && at.vault !== companyUid) return false;
  return safeHqPath(at.path) !== null;
}

const typeOk = (v, type) => {
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => t === "string" ? typeof v === "string" : t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" && Number.isFinite(v) : t === "boolean" ? typeof v === "boolean" : t === "array" ? Array.isArray(v) : t === "object" ? !!v && typeof v === "object" && !Array.isArray(v) : t === "null" ? v === null : true);
};

/** What is wrong with the arguments, against the schema HQ itself publishes; [] when fine. @param {Record<string, unknown>} args @param {any} schema */
export function schemaProblems(args, schema) {
  const out = [];
  const props = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object" ? schema.properties : null;
  if (!props) return out;
  for (const r of Array.isArray(schema.required) ? schema.required : []) if (args[r] === undefined || args[r] === null || args[r] === "") out.push(`« ${r} » manque`);
  for (const [k, v] of Object.entries(args)) {
    const p = Object.hasOwn(props, k) ? props[k] : null;
    if (!p) { if (schema.additionalProperties === false) out.push(`« ${k} » n'existe pas`); continue; }
    if (p.type && !typeOk(v, p.type)) out.push(`« ${k} » doit être ${Array.isArray(p.type) ? p.type.join(" ou ") : p.type}`);
    if (Array.isArray(p.enum) && !p.enum.includes(v)) out.push(`« ${k} » : ${p.enum.slice(0, 12).join(", ")}`);
  }
  return out;
}

/** The schema in one line per argument, for the model to correct itself. @param {any} schema */
export function schemaHint(schema) {
  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : {};
  const req = new Set(Array.isArray(schema?.required) ? schema.required : []);
  return Object.entries(props).filter(([k]) => k !== "company").map(([k, p]) => `${k}${req.has(k) ? "*" : ""} (${Array.isArray(p?.type) ? p.type.join("|") : p?.type ?? "?"}${Array.isArray(p?.enum) ? ` : ${p.enum.slice(0, 12).join("|")}` : ""})${p?.description ? ` ${String(p.description).replace(/\s+/g, " ").slice(0, 120)}` : ""}`).join(" ; ").slice(0, 1500);
}

export const MAX_WRITE_CHARS = 40_000;

/**
 * The arguments as they will really be sent: the agency's company put by us
 * (never the model's), paths checked, HQ's own schema respected.
 * Throws HqRefused when the call must not be made.
 * @param {unknown} tool
 * @param {unknown} rawArgs
 * @param {{ want: "read" | "write", company: string, companyUid?: string | null, schema?: any }} opts
 * @returns {Record<string, unknown>}
 */
export function prepareHqArgs(tool, rawArgs, { want, company, companyUid = null, schema = null }) {
  const c = classify(tool);
  if (c.access !== want) {
    if (want === "read" && c.access === "write") throw new HqRefused(`${tool} écrit dans HQ : passe par hq_write (préparation, puis accord de la personne).`);
    throw new HqRefused(`${String(tool).slice(0, 60)} n'est pas ouvert à Mo (${c.why}).`);
  }
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== "object" || Array.isArray(rawArgs))) throw new HqRefused("Arguments illisibles.");
  const args = { .../** @type {Record<string, unknown>} */ (rawArgs ?? {}) };
  delete args.company;
  for (const k of Object.keys(args)) if (args[k] === undefined || args[k] === null) delete args[k];

  for (const k of ["path", "prefix"]) {
    if (args[k] === undefined || (k === "prefix" && args[k] === "")) continue;
    const p = safeHqPath(args[k]);
    if (!p) throw new HqRefused(`Chemin HQ non ouvert : ${String(args[k]).slice(0, 80)}.`);
    args[k] = p;
  }
  if (tool === "fetch" && !openHqId(args.id, companyUid)) throw new HqRefused("Ce document n'est pas dans l'espace ouvert de l'agence.");
  // Other ids that carry a vault (hq_content_get takes the same ones): read when they can be, refused when they point elsewhere.
  if (tool !== "fetch" && typeof args.id === "string" && decodeHqId(args.id) && !openHqId(args.id, companyUid)) throw new HqRefused("Ce document n'est pas dans l'espace ouvert de l'agence.");

  if (want === "write") {
    if (JSON.stringify(args).length > MAX_WRITE_CHARS) throw new HqRefused(`Contenu trop long pour une écriture (${MAX_WRITE_CHARS} caractères au plus).`);
    if (tool === "hq_files_create" || tool === "hq_files_update") {
      if (typeof args.path !== "string" || !WRITABLE_FILE.test(args.path)) throw new HqRefused("Un fichier s'écrit dans un projet : projects/<client>/… en .md, .txt, .csv, .yaml ou .json.");
      if (typeof args.content !== "string" || !args.content.trim()) throw new HqRefused("Le contenu du fichier est vide.");
    }
    // Without the version it was read at, an update would erase what a colleague wrote meanwhile.
    if (tool === "hq_files_update" && !args.expectedEtag) throw new HqRefused("Lis d'abord le fichier (hq_files_stat donne etag) : expectedEtag est obligatoire pour modifier.");
    if (tool === "hq_skill_update" && !args.expectedContentHash) throw new HqRefused("Lis d'abord le skill (currentContentHash) : expectedContentHash est obligatoire pour modifier.");
    if (tool === "hq_project_journal_append" && !(typeof args.project === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(args.project))) throw new HqRefused("Il faut le dossier HQ du projet (project : « naturalia »).");
  }

  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : null;
  // Without a schema, every tool but the global ones takes the company.
  const global = tool === "search" || tool === "fetch" || tool === "hq_context_grounding" || tool === "hq_ping" || tool === "hq_version" || tool === "hq_whoami" || tool === "hq_companies_list";
  if (props ? Object.hasOwn(props, "company") : !global) args.company = company;
  const problems = schemaProblems(args, schema);
  if (problems.length) throw new HqRefused(`Arguments de ${tool} à corriger : ${problems.join(", ")}. Attendu : ${schemaHint(schema)}`);
  return args;
}

/** The list HQ really exposes, against this table: what nobody has classified yet (closed), what disappeared. @param {string[]} live */
export function compareWithLive(live) {
  const seen = new Set(live);
  return { unclassified: live.filter((n) => !Object.hasOwn(HQ_TOOLS, n)).sort(), missing: [...MO_HQ_READ_TOOLS, ...MO_HQ_WRITE_TOOLS].filter((n) => !seen.has(n)) };
}
