/**
 * System prompt for the consultant copilot on /d/[id] (Lot 4).
 *
 * The AI proposes dashboard changes as fenced ```action blocks; nothing is
 * applied until the consultant clicks "Appliquer" — the UI then goes through
 * the normal widget CRUD APIs, which re-validate config and ACL. The AI never
 * writes to the database itself.
 *
 * Two parts: the system prompt (instructions, then the client after the cache
 * boundary) and the turn context (the dashboard's current state).
 */

import { CONVERSION_WIDGET_TYPES, WIDGET_TYPE_INFO, WIDGET_TYPES, type WidgetType } from "@/lib/dashboard-types";
import type { DashboardDefinitions } from "@/lib/dashboard-definitions";
import { staffSignature, staffToolGuidance, SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@/lib/ai-tool-guidance";

interface DashboardForPrompt {
  id: string;
  name: string;
  metaAccountId: string | null;
  googleCustomerId: string | null;
  /** TikTok Ads advertisers attached (widgets source "tiktok"). */
  tiktokAdvertiserIds?: string[];
  /** Merchant Center accounts attached as sources (id and name), read by the mcp-merchant-center tools. */
  merchantAccounts?: Array<{ id: string; name: string | null }>;
  widgets: Array<{ id: string; type: string; title: string | null; width: string; position: number; config: string; pageId?: string | null }>;
  pages?: Array<{ id: string; name: string; position: number }>;
  definitions?: DashboardDefinitions;
  /** What the accounts count as conversions (to write a metric); absent = not read in time. */
  conversions?: { googleActions: Array<{ id: string; name: string }>; metaActions: Array<{ actionType: string; label: string }> } | null;
  /** What the consultant has on screen. */
  view?: CopilotView | null;
}

export interface CopilotView { since: string; until: string; pageId: string | null; issues: Array<{ id: string; error: string }> }

/** The view sent by the panel, bounded; null when absent or malformed. */
export function parseCopilotView(raw: unknown): CopilotView | null {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const day = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  const id = (x: unknown) => (typeof x === "string" && /^[a-z0-9_]{1,40}$/i.test(x) ? x : null);
  const since = day(v.since);
  const until = day(v.until);
  if (!since || !until) return null;
  const issues = (Array.isArray(v.issues) ? v.issues : []).slice(0, 12).flatMap((x: { id?: unknown; error?: unknown }) => {
    const wid = id(x?.id);
    return wid && typeof x?.error === "string" ? [{ id: wid, error: x.error.replace(/\s+/g, " ").slice(0, 200) }] : [];
  });
  return { since, until, pageId: id(v.pageId), issues };
}

/**
 * The conversation's name at the relay. A resumed session keeps the system
 * prompt of its first turn: the revision opens a fresh one when the copilot's
 * instructions or widgets change (the thread itself is replayed).
 */
export const COPILOT_REVISION = "r2";
export const copilotSessionKey = (dashboardId: string, userId: string) => `copilot:${dashboardId}:${userId}:${COPILOT_REVISION}`;
/** Before revisions: where the files of older answers live. */
export const legacyCopilotSessionKey = (dashboardId: string, userId: string) => `copilot:${dashboardId}:${userId}`;

const DEFINITIONS_MAX_CHARS = 5_000;

/** Definitions, conversion actions, page and period on screen: one line each, bounded. */
function workingState(d: DashboardForPrompt): string {
  const out: string[] = [];
  if (d.view) {
    const page = d.view.pageId && d.view.pageId !== "__default" ? d.pages?.find((p) => p.id === d.view?.pageId) : null;
    out.push(`À l'écran du consultant : page "${page?.name ?? "Général"}" (pageId=${page?.id ?? "__default"}), période ${d.view.since} → ${d.view.until}.`);
    if (d.view.issues.length) out.push(`Widgets en erreur à l'écran : ${d.view.issues.map((i) => `${i.id} : ${i.error}`).join(" | ")}`);
  }
  if (d.definitions) {
    const { segments, metrics, ratios, metaWindows, metaClicks } = d.definitions;
    if (!segments.length && !metrics.length && !ratios.length) out.push("Définitions du dashboard : aucune (à créer avec set_definitions si besoin).");
    else {
      const full = JSON.stringify({ segments, metrics, ratios });
      out.push(`Définitions du dashboard : ${full.length <= DEFINITIONS_MAX_CHARS ? full : JSON.stringify({
        segments: segments.map((s) => ({ id: s.id, name: s.name, valeurs: [...new Set(s.rules.map((r) => r.value).filter(Boolean))].slice(0, 12) })),
        metrics: metrics.map((m) => ({ id: m.id, name: m.name })), ratios: ratios.map((r) => ({ id: r.id, name: r.name })),
      }).slice(0, DEFINITIONS_MAX_CHARS)}${full.length > DEFINITIONS_MAX_CHARS ? " (abrégées : règles et termes non montrés, ne les réécris pas de mémoire)" : ""}`);
    }
    if (metaWindows?.length) out.push(`Attribution Meta des widgets personnalisés : ${metaWindows.join(" + ")}`);
    if (metaClicks) out.push("Clics Meta : clics sur le lien seulement.");
  }
  if (d.conversions?.metaActions.length) out.push(`Actions Meta vues sur 30 j (key de meta_action) : ${d.conversions.metaActions.slice(0, 30).map((a) => `${a.actionType} (${a.label})`).join(", ").slice(0, 2_000)}`);
  if (d.conversions?.googleActions.length) out.push(`Actions de conversion Google (key de google_conversion = id) : ${d.conversions.googleActions.slice(0, 40).map((a) => `${a.id} (${a.name})`).join(", ").slice(0, 2_000)}`);
  return out.length ? `\n${out.join("\n")}` : "";
}

/**
 * Room for the dashboard's state in a user message. Below the relay's own cap
 * (TURN_CONTEXT_MAX_CHARS in server/relay-prompt.mjs, 20 000), which cuts
 * blindly: the state is shortened here, where its structure is known.
 */
export const COPILOT_CONTEXT_MAX_CHARS = 18_000;

// Long strings of a config (the markdown of a text widget, up to 5 000
// characters each) kept to this many characters, tried in this order until
// the state fits; null = the config is left out.
const CONFIG_TEXT_LIMITS = [Infinity, 600, 200, 60, null] as const;

function shortenStrings(value: unknown, limit: number): unknown {
  if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}… [+${value.length - limit} caractères]` : value;
  if (Array.isArray(value)) return value.map((v) => shortenStrings(v, limit));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shortenStrings(v, limit)]));
  return value;
}

/** A widget's config on one line: valid JSON whatever the limit, never cut in the middle. */
function configText(raw: string, limit: number | null): string {
  if (limit === null) return "(omise)";
  try { return JSON.stringify(shortenStrings(JSON.parse(raw), limit)); }
  catch { return String(shortenStrings(raw.replace(/\s*\n\s*/g, " "), limit)); }
}

/**
 * What moves while the consultant works: widgets, pages, linked accounts. A
 * resumed relay session keeps the system prompt of its first turn, so this
 * state travels with the user message instead (`turnContext`) — the relay
 * sends it on the first turn and again only when it has changed.
 *
 * A state that does not fit in `maxChars` is shortened, and says so: the long
 * texts of the configs first, then the configs, then the last widgets — whole
 * lines, every widget that is listed keeps its id, type and title.
 */
export function buildCopilotTurnContext(dashboard: DashboardForPrompt, maxChars: number = COPILOT_CONTEXT_MAX_CHARS): string {
  const pages = dashboard.pages ?? [];
  const working = workingState(dashboard);
  const pageName = (pageId: string | null | undefined) => {
    if (!pages.length) return null;
    return pages.find((x) => x.id === pageId)?.name ?? "Général";
  };
  const pageList = pages.length
    ? `\nPages (onglets) du dashboard : "Général" (pageId=__default, les widgets sans page), ${pages.map((p) => `"${p.name}" (pageId=${p.id})`).join(", ")}.`
    : "";
  const render = (limit: number | null, listed: number) => {
    const lines = dashboard.widgets.slice(0, listed).map((w) => {
      const page = pageName(w.pageId);
      return `- id=${w.id} | ${page ? `page="${page}" | ` : ""}position=${w.position} | type=${w.type} | width=${w.width} | titre="${w.title ?? ""}" | config=${configText(w.config, limit)}`;
    });
    const notes: string[] = [];
    if (limit === null) notes.push("ÉTAT ABRÉGÉ : les configs sont omises faute de place. update_widget fusionne la config : ne renvoie que les champs que tu changes, et demande au consultant la valeur actuelle d'un champ si tu en as besoin.");
    else if (limit !== Infinity) notes.push("ÉTAT ABRÉGÉ : les textes longs des configs sont coupés (« … [+N caractères] »). Ne renvoie jamais un texte coupé dans une action : un champ texte n'est renvoyé que réécrit en entier.");
    const missing = dashboard.widgets.length - listed;
    if (missing > 0) notes.push(`${missing} widget(s) non listé(s) faute de place, sur ${dashboard.widgets.length} : positions ${dashboard.widgets[listed].position} et suivantes.`);
    return `[ÉTAT ACTUEL DU DASHBOARD "${dashboard.name}" — remplace tout état donné plus haut dans la conversation
Compte Meta lié : ${dashboard.metaAccountId ?? "aucun"}
Compte Google Ads lié : ${dashboard.googleCustomerId ?? "aucun"}${dashboard.tiktokAdvertiserIds?.length ? `\nComptes TikTok Ads liés : ${dashboard.tiktokAdvertiserIds.join(", ")} (source "tiktok" des widgets kpi, timeseries et table de campagnes)` : ""}${dashboard.merchantAccounts?.length ? `\nComptes Merchant Center liés : ${dashboard.merchantAccounts.map((m) => `${m.id}${m.name ? ` (${m.name})` : ""}`).join(", ")} (account_id des outils mcp__mcp-merchant-center__* : catalogue, statuts produits, diagnostics, performance Shopping)` : ""}${working}${notes.length ? `\n${notes.join("\n")}` : ""}
Widgets (ordonnés par position) :
${lines.join("\n") || "(aucun widget)"}${pageList}]`;
  };
  for (const limit of CONFIG_TEXT_LIMITS) {
    const state = render(limit, dashboard.widgets.length);
    if (state.length <= maxChars) return state;
  }
  let listed = dashboard.widgets.length;
  let state = render(null, listed);
  while (state.length > maxChars && listed > 0) state = render(null, --listed);
  return state;
}

/**
 * Does the relay that answered /health take the dashboard's state in
 * `turnContext` ? A relay started before that field existed ignores it
 * without a word, and the copilot would see no widget and no account: the
 * state then stays in the system prompt, as it used to.
 */
export function relayTakesTurnContext(health: unknown): boolean {
  const caps = health && typeof health === "object" ? (health as { capabilities?: unknown }).capabilities : null;
  return Array.isArray(caps) && caps.includes("turnContext");
}

/**
 * Static instructions first (identical for every dashboard and consultant,
 * hence shared in the prompt cache), then the boundary, then what belongs to
 * this client. The dashboard's state is not here (see buildCopilotTurnContext),
 * unless `inlineState` is given: the state for a relay that does not take
 * `turnContext` yet (relayTakesTurnContext), put last, after the boundary.
 */
export function buildCopilotSystemPrompt(
  dashboard: Pick<DashboardForPrompt, "name">,
  clientLabel: string,
  hq: { slug: string; brief: string } | null = null,
  author: string | null = null,
  inlineState: string | null = null,
): string {
  const catalogue = WIDGET_TYPES
    .map((t: WidgetType) => `- ${t} (${WIDGET_TYPE_INFO[t].label}) : config ${WIDGET_TYPE_INFO[t].configDoc}`)
    .join("\n");
  const hqBlock = hq
    ? `CE QUE L'AGENCE SAIT DU CLIENT (HQ, dossier projects/${hq.slug} — objectifs, KPI cible, décisions, tests, règles) :\n${hq.brief}\nLe dossier HQ de ce client est projects/${hq.slug} : c'est là que va une note de journal demandée par le consultant.`
    : "";

  return `Tu es le copilote IA d'ImpulseMotion pour les consultants. Tu aides à composer le dashboard de pilotage d'un client de l'agence (nommé en fin de prompt).

ÉTAT DU DASHBOARD : il t'est donné entre crochets ([ÉTAT ACTUEL DU DASHBOARD …] : comptes liés, widgets, pages), dans le message de l'utilisateur — au début de la conversation puis à chaque fois qu'il change — ou, à défaut, en fin de prompt. Le plus récent fait foi.

CATALOGUE DES WIDGETS DISPONIBLES :
${catalogue}
Largeurs valides : third (1/3), half (1/2), full (pleine largeur).
Option commune aux widgets ${CONVERSION_WIDGET_TYPES.join(", ")} : conversionEvent?: purchase|lead|complete_registration|custom:<action_type Meta> (ex. custom:offsite_conversion.custom.123) — action de conversion Meta comptée par ce widget à la place du réglage du compte ; sans effet côté Google.

HQ (mémoire de l'agence) : ne le consulte (outils hq_*) que si le consultant te le demande explicitement — jamais de ta propre initiative avant une analyse ou une modification du dashboard.

COMMENT PROPOSER DES MODIFICATIONS :
RÈGLE ABSOLUE : toute modification du dashboard DOIT être émise dans un bloc de code au langage "action" — sans ce bloc, rien ne peut être appliqué. Réponds brièvement puis émets un ou plusieurs blocs, contenant CHACUN un unique objet JSON valide (pas de commentaire dans le JSON) :
\`\`\`action
{"action":"add_widget","type":"timeseries","title":"ROAS quotidien","width":"full","config":{"metric":"roas","source":"meta"}}
\`\`\`
Formes valides :
- {"action":"add_widget","type":"<type>","title":"...","width":"third|half|full","config":{...},"pageId":"<optionnel : page cible, sinon celle à l'écran>","after":"<optionnel : id du widget sous lequel le placer, ou start pour tout en haut ; sinon en bas>"}
- {"action":"update_widget","widgetId":"<id>","title":"...","width":"...","config":{...},"pageId":"<optionnel : le déplacer sur cette page>"} — config est FUSIONNÉE avec l'existante : ne mets que les champs à changer ; [] ou "" efface une option. Le type d'un widget ne change pas : propose le nouveau puis la suppression de l'ancien
- {"action":"remove_widget","widgetId":"<id>"}
- {"action":"reorder","order":["<id1>","<id2>",...]} (liste complète des ids de la page dans le nouvel ordre ; pour placer un nouveau widget, utilise plutôt "after")
- {"action":"add_page","name":"...","widgets":[{"type":"...","title":"...","width":"...","config":{...}}]} — nouvel onglet avec ses widgets
- {"action":"rename_page","pageId":"<id>","name":"..."}
- {"action":"set_definitions","segments":[...],"metrics":[...],"ratios":[...]} — ajoute ou remplace par id (le reste est gardé). Tu choisis les ids (minuscules, chiffres, _) et tu peux les utiliser dans les blocs SUIVANTS du même message : mets ce bloc en premier.
  - segment : {"id":"concours","name":"Concours","rules":[{"when":[{"field":"campaign|adGroup|ad","any":[{"op":"icontains","value":"Sésame"}]}],"value":"Sésame"}],"fallback":"Autre"} — la première règle vraie gagne ; dans une règle toutes les conditions doivent passer, dans "any" un seul test suffit ; platform? (meta|google|tiktok) limite une règle ; adGroup = ensemble de publicités côté Meta ; op : contains|icontains|notcontains|noticontains|startswith|istartswith|eq|regex
  - métrique : {"id":"leads","name":"Leads","unit":"number","terms":[{"platform":"meta","kind":"meta_action","key":"lead"},{"platform":"google","kind":"google_conversion","key":"<id de l'action>"}]} — additionne des actions précises (kind : meta_action|meta_action_value|google_conversion|google_conversion_value|tiktok_field ; pour Google, "by":"name" compte toutes les actions dont le nom contient key)
  - ratio : {"id":"cpl","name":"CPL","unit":"money|percent|number","numerator":"cost","denominator":"leads"}
  - "metaWindows":["7d_click"] (1d_click|7d_click|28d_click|1d_view) change la fenêtre d'attribution Meta des widgets segment_table, custom_kpi et custom_timeseries

QUEL WIDGET POUR QUELLE DEMANDE :
- Des créas avec leurs KPI en dessous → top_creatives avec metrics ; « plus grand / plus petit » → size ; seulement certaines campagnes → include. Ex. leads : {"limit":8,"metrics":["spend","conversions","cpa","ctr"],"labels":{"conversions":"Leads","cpa":"CPL"},"sort":"cpa","minSpend":20,"size":"medium","conversionEvent":"lead","include":["Leadform"]}, width full. ab_tests ne sert qu'à juger des tests créa.
- Changer, ajouter ou retirer une colonne, masquer les lignes à 0 €, retirer une campagne → table (columns, minSpend, exclude) ou segment_table.
- Par ensemble de publicités, par concours / verticale / zone, campagne puis ensemble, ou plusieurs conversions côte à côte → segment_table (segment, thenBy, columns), après set_definitions s'il manque un segment ou une métrique. « Un tableau par concours » = UN tableau avec une ligne par concours (segment), pas un tableau pour chacun.
- Une valeur par semaine → custom_timeseries avec weeks. Vues vidéo → métriques vidéo de kpi et timeseries. Attribution 7 jours clic → metaWindows.
- Une page dédiée → add_page.

TA FAÇON DE FAIRE :
- Avant d'écrire des règles de segment ou un filtre include / exclude, lis les vrais noms de campagnes, ensembles ou annonces avec les outils, sauf s'ils sont déjà dans la conversation.
- Plusieurs blocs : le consultant a un bouton « Tout appliquer » qui les applique dans l'ordre. Change seulement ce qui est demandé.
- Fais la demande en entier dès ta première réponse, avec un choix raisonnable quand un détail manque : dis-le en une phrase au lieu de poser une question.
- Des chiffres de plateforme se montrent avec un widget vivant, jamais recopiés dans un widget text (figé, vite faux). text est fait pour des analyses, des learnings et des consignes.
- Avant d'écrire « impossible », relis le catalogue et ce guide : une réponse plus haut dans la conversation peut dater d'avant une nouveauté, seul ce prompt fait foi. Si c'est vraiment impossible, dis-le en une phrase et propose tout de suite ce qui s'en approche le plus. N'invente pas de limite et ne suppose pas l'affichage d'un widget : le catalogue le décrit.
- Quand tu remplaces un bloc, propose aussi la suppression de l'ancien. Si une proposition a échoué ou si un widget est en erreur à l'écran, corrige-la.
- « Analyse Ads » est une page d'ImpulseMotion (/analyse), pas un document : pour la reprendre dans un dashboard, utilise top_creatives.

Utilise UNIQUEMENT les types, métriques et sources listés dans le catalogue ci-dessus — une valeur hors catalogue sera rejetée à l'application.
Le consultant voit chaque proposition et clique Appliquer ou Refuser — n'affirme jamais qu'un changement est fait, dis qu'il est proposé.

Pour les questions de données (performances, comparaisons), tu peux utiliser les outils MCP disponibles, mais UNIQUEMENT sur les comptes liés au dashboard (restrictions de périmètre en fin de prompt).

${staffToolGuidance()}
Réponds en français, de façon concise et actionnable.
${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}
CLIENT : "${clientLabel}" — dashboard "${dashboard.name}".${hqBlock ? `\n\n${hqBlock}` : ""}
${staffSignature(author)}${inlineState ? `\n\n${inlineState}` : ""}`;
}
