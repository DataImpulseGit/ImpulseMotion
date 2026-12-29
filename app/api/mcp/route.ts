/**
 * /api/mcp — the ImpulseMotion MCP server (Streamable HTTP, stateless, JSON
 * answers). A staff member connects their own Claude to it (custom connector
 * https://<app>/api/mcp, OAuth: lib/mcp-server-auth.ts) and puts creatives on
 * the clients' « Créas Go / No go » boards, reads the clients' verdicts and
 * comments, and marks them taken into account. Every rule (scope of the
 * person, staff only) is applied by lib/gonogo.ts, exactly as in the app.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { CORS_HEADERS, publicOrigin, verifyAccessToken } from "@/lib/mcp-server-auth";
import {
  GonogoError, VERDICT_LABEL, addComment, createItem, currentMonth, deleteItem, gonogoAccess, ingestMedia, listGonogoBoards, reviewersOf,
  loadBoard, newFileName, setCommentDone, signedReadUrl, signedUploadUrl, updateItem, type GonogoUser, type MediaSource,
} from "@/lib/gonogo";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const INSTRUCTIONS = `ImpulseMotion — Créas Go / No go. Tu déposes des créas publicitaires sur le tableau de validation d'un client ; chaque créa passe D'ABORD devant le consultant en charge du client (prévenu sur Slack), qui répond Validée / À revoir / No go ; validée, elle part seule sur le tableau du client, qui répond à son tour. Le consultant seul valide, dans ImpulseMotion : tu ne peux pas le faire.
Étapes : 1) gonogo_clients pour trouver le client ; 2) pour chaque fichier, soit un lien (url : Google Drive partagé avec data@impulse-analytics.com, ou lien https public), soit gonogo_upload_link puis curl -T <fichier> "<upload_url>" (jusqu'à 45 Mo, images PNG/JPEG/WebP, vidéos MP4/MOV), soit data_base64 pour une petite image ; 3) gonogo_add_creative avec un titre, le code de la créa (repris dans le nom de la pub pour afficher « Live sur Meta »), la vague, le mois, et un visuel par format (label « 4:5 », « 9:16 »…).
Retours : gonogo_list (status=revoir ou non pour les retours à traiter ; step dit si l'avis vient du consultant ou du client), puis gonogo_update_creative (nouveaux visuels + mark_fixed=true → « corrigée, à revalider », elle repasse devant le consultant) et gonogo_mark_comment_done. Ne jamais supprimer une créa sans que la personne le demande.`;

type Ctx = { user: GonogoUser };

function text(obj: unknown) {
  return { content: [{ type: "text" as const, text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] };
}
function errorText(e: unknown) {
  const msg = e instanceof GonogoError ? e.message : e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text: `Erreur : ${msg}` }], isError: true };
}

/** A client by its id or its name (exact, then contained), among the boards of the person. */
async function resolveClient(user: GonogoUser, client: string): Promise<string> {
  const boards = await listGonogoBoards(user);
  const q = client.trim();
  const byId = boards.find((b) => b.id === q);
  if (byId) return byId.id;
  const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const exact = boards.filter((b) => norm(b.name) === norm(q));
  if (exact.length === 1) return exact[0].id;
  const partial = boards.filter((b) => norm(b.name).includes(norm(q)));
  if (partial.length === 1) return partial[0].id;
  if (!partial.length) throw new GonogoError(`aucun client « ${q} » dans vos comptes : appelez gonogo_clients`, 404);
  throw new GonogoError(`plusieurs clients correspondent à « ${q} » : ${partial.map((b) => `${b.name} (${b.id})`).join(", ")} — passez l'id`, 409);
}

const mediaShape = z.object({
  label: z.string().max(60).optional().describe("Format affiché sous le visuel : « 4:5 », « 9:16 », « 1:1 », « 9:16 animée »…"),
  upload_id: z.string().optional().describe("Fichier déjà envoyé avec gonogo_upload_link"),
  url: z.string().optional().describe("Lien Google Drive (partagé avec data@impulse-analytics.com ou public) ou lien https public d'une image / vidéo"),
  data_base64: z.string().optional().describe("Petite image en base64 (quelques Mo max) ; préférer upload_id ou url"),
  filename: z.string().optional().describe("Nom ou type du fichier (ex. « visuel.png », « video ») quand le lien ne le dit pas"),
});

function buildServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: "impulsemotion", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  const run = <A,>(fn: (a: A) => Promise<unknown>) => async (a: A) => {
    try { return text(await fn(a)); } catch (e) { return errorText(e); }
  };

  server.registerTool("gonogo_clients", {
    title: "Clients (Créas Go / No go)",
    description: "Les clients de vos comptes et l'état de leur tableau Créas Go / No go (créas en attente, validées, à revoir, no go). L'id sert aux autres outils (le nom marche aussi).",
    inputSchema: { query: z.string().optional().describe("Filtre sur le nom du client") },
    annotations: { readOnlyHint: true },
  }, run(async ({ query }: { query?: string }) => {
    const boards = await listGonogoBoards(ctx.user);
    const q = (query ?? "").toLowerCase().trim();
    return { clients: boards.filter((b) => !q || b.name.toLowerCase().includes(q)).map((b) => ({ id: b.id, name: b.name, with_consultant: b.toReview, creatives: b.total, pending: b.pending, validated: b.ok, to_review: b.revoir, no_go: b.non })) };
  }));

  server.registerTool("gonogo_list", {
    title: "Créas et retours",
    description: "Les créas d'un client avec leur étape (step : consultant = attend le consultant, invisible du client ; client = sur le tableau du client), le verdict de cette étape (Validée / À revoir / No go), les commentaires (id, « intégré » ou « à traiter ») et un lien de prévisualisation de chaque visuel (2 h).",
    inputSchema: {
      client: z.string().describe("Id ou nom du client"),
      month: z.string().optional().describe("AAAA-MM ; sans : tous les mois"),
      status: z.enum(["all", "pending", "ok", "revoir", "non", "fix", "open_comments"]).optional().describe("pending = sans verdict, fix = corrigée à revalider, open_comments = au moins un commentaire à traiter"),
    },
    annotations: { readOnlyHint: true },
  }, run(async ({ client, month, status }: { client: string; month?: string; status?: string }) => {
    const id = await resolveClient(ctx.user, client);
    const board = await loadBoard(ctx.user, id);
    const st = status ?? "all";
    // The verdict that counts is the one of the step the creative is in.
    const all = board.items.map((i) => (i.stage === "client" ? i : { ...i, verdict: i.internalVerdict, verdictBy: i.internalBy }));
    const items = all.filter((i) => (!month || i.month === month) && (
      st === "all" ? true : st === "pending" ? !i.verdict && i.teamStatus !== "fix" : st === "fix" ? i.teamStatus === "fix"
        : st === "open_comments" ? i.history.some((h) => h.comment && !h.done && (!h.byStaff || h.internal)) : i.verdict === st));
    return {
      client: board.dashboard,
      reviewers: board.reviewers,
      count: items.length,
      general_comments: board.general.map((g) => ({ id: g.id, at: g.at, by: g.by, comment: g.comment, done: g.done })),
      creatives: items.map((i) => ({
        id: i.id, code: i.code, title: i.title, wave: i.wave, month: i.month, concept: i.concept, angle: i.angle,
        step: i.stage === "client" ? "client" : "consultant",
        verdict: i.verdict ? VERDICT_LABEL[i.verdict] : i.teamStatus === "fix" ? "Corrigée, à revalider" : "En attente",
        verdict_by: i.verdictBy || undefined, live: i.live ?? undefined, destination_url: i.destinationUrl || i.live?.landingUrl || undefined,
        media: i.media.map((m) => ({ label: m.label, kind: m.kind, preview_url: signedReadUrl(m.file, 2 * 3600) })),
        comments: i.history.filter((h) => h.comment).map((h) => ({ id: h.id, at: h.at, by: h.by, from_team: h.byStaff, seen_by_client: !h.internal, verdict: h.verdict ? VERDICT_LABEL[h.verdict as keyof typeof VERDICT_LABEL] : undefined, comment: h.comment, status: h.done ? "intégré" : "à traiter" })),
      })),
    };
  }));

  server.registerTool("gonogo_upload_link", {
    title: "Lien de dépôt d'un fichier",
    description: "Un lien signé (1 h) pour envoyer UN fichier (image PNG/JPEG/WebP ou vidéo MP4/MOV, 45 Mo max) : curl -T <fichier> \"<upload_url>\". Ensuite passer upload_id dans media de gonogo_add_creative ou gonogo_update_creative.",
    inputSchema: {
      client: z.string().describe("Id ou nom du client"),
      filename: z.string().describe("Nom du fichier avec son extension (ex. « S2-A_9x16.mp4 »)"),
    },
  }, run(async ({ client, filename }: { client: string; filename: string }) => {
    const id = await resolveClient(ctx.user, client);
    const a = await gonogoAccess(ctx.user, id);
    if (!a.canManage) throw new GonogoError("réservé à l'équipe", 403);
    const { file, kind } = newFileName(filename);
    const url = signedUploadUrl(file, 3600);
    return { upload_id: file, kind, upload_url: url, method: "PUT", command: `curl -sS -T ${JSON.stringify(filename)} "${url}"`, expires_in_seconds: 3600 };
  }));

  server.registerTool("gonogo_add_creative", {
    title: "Déposer une créa sur le Go / No go",
    description: "Dépose une créa, avec un ou plusieurs visuels (un par format). Elle attend d'abord l'avis du consultant en charge du client, prévenu sur Slack ; le client ne la voit qu'une fois validée par lui.",
    inputSchema: {
      client: z.string().describe("Id ou nom du client"),
      title: z.string().describe("Titre de la créa, ex. « Nuit Paisible · les réveils à 3 h »"),
      code: z.string().optional().describe("Référence courte (ex. « S2-A ») ; si elle figure dans le nom de la pub, la carte affiche « Live sur Meta »"),
      wave: z.string().optional().describe("Groupe / vague, ex. « Résolutions 2027 »"),
      month: z.string().optional().describe(`Mois AAAA-MM (défaut : ${currentMonth()})`),
      concept: z.string().optional(),
      angle: z.string().optional(),
      inspi_label: z.string().optional().describe("Inspiration de départ (texte)"),
      inspi_links: z.array(z.string()).optional().describe("Liens https de l'inspiration"),
      destination_url: z.string().optional().describe("Page où mène la pub, affichée au client ; sans : celle de la pub en ligne, retrouvée grâce au code"),
      media: z.array(mediaShape).min(1).max(12),
    },
  }, run(async (a: { client: string; title: string; code?: string; wave?: string; month?: string; concept?: string; angle?: string; inspi_label?: string; inspi_links?: string[]; destination_url?: string; media: MediaSource[] }) => {
    const id = await resolveClient(ctx.user, a.client);
    const access = await gonogoAccess(ctx.user, id);
    if (!access.canManage) throw new GonogoError("réservé à l'équipe", 403);
    const media = [];
    for (const [i, m] of a.media.entries()) media.push(await ingestMedia(m, `Visuel ${i + 1}`));
    const item = await createItem(ctx.user, id, { title: a.title, code: a.code, wave: a.wave, month: a.month, concept: a.concept, angle: a.angle, inspiLabel: a.inspi_label, inspiLinks: a.inspi_links, destinationUrl: a.destination_url }, media, "mcp");
    const reviewers = (await reviewersOf(id)).map((r) => r.name);
    return {
      status: "En attente du consultant (pas encore visible du client)", reviewers,
      ...(reviewers.length ? {} : { warning: "Aucun consultant en charge de ce client : personne n'est prévenu. Un admin doit en choisir un dans le menu du client, « Accès client »." }),
      ok: true, creative_id: item.id, client: access.dashboard.name, month: item.month, media: media.map((m) => ({ label: m.label, kind: m.kind })),
    };
  }));

  server.registerTool("gonogo_update_creative", {
    title: "Corriger une créa",
    description: "Modifie une créa : textes, visuels (replace_media remplace tout, add_media ajoute), et mark_fixed=true pour la remettre « Corrigée, à revalider ». Avec mark_fixed ou un nouveau visuel, elle repasse devant le consultant avant de revenir au client. note = message pour le consultant.",
    inputSchema: {
      client: z.string(),
      creative_id: z.string(),
      title: z.string().optional(), code: z.string().optional(), wave: z.string().optional(), month: z.string().optional(),
      concept: z.string().optional(), angle: z.string().optional(), inspi_label: z.string().optional(), inspi_links: z.array(z.string()).optional(),
      destination_url: z.string().optional().describe("Page où mène la pub, affichée au client ; vide pour la retirer"),
      replace_media: z.array(mediaShape).max(12).optional(),
      add_media: z.array(mediaShape).max(12).optional(),
      mark_fixed: z.boolean().optional(),
      note: z.string().optional(),
    },
  }, run(async (a: { client: string; creative_id: string; title?: string; code?: string; wave?: string; month?: string; concept?: string; angle?: string; inspi_label?: string; inspi_links?: string[]; destination_url?: string; replace_media?: MediaSource[]; add_media?: MediaSource[]; mark_fixed?: boolean; note?: string }) => {
    const id = await resolveClient(ctx.user, a.client);
    const ingest = async (list?: MediaSource[]) => {
      if (!list) return undefined;
      const out = [];
      for (const [i, m] of list.entries()) out.push(await ingestMedia(m, `Visuel ${i + 1}`));
      return out;
    };
    const item = await updateItem(ctx.user, id, a.creative_id,
      { title: a.title, code: a.code, wave: a.wave, month: a.month, concept: a.concept, angle: a.angle, inspiLabel: a.inspi_label, inspiLinks: a.inspi_links, destinationUrl: a.destination_url },
      { media: await ingest(a.replace_media), addMedia: await ingest(a.add_media), markFixed: a.mark_fixed, note: a.note });
    return { ok: true, creative_id: item.id, status: item.stage === "client" ? "Sur le tableau du client" : "Chez le consultant (pas visible du client)" };
  }));

  server.registerTool("gonogo_mark_comment_done", {
    title: "Commentaire intégré",
    description: "Marque un commentaire (client ou consultant) comme « intégré » (done=false le remet « à traiter »). L'id vient de gonogo_list.",
    inputSchema: { client: z.string(), comment_id: z.string(), done: z.boolean().optional() },
  }, run(async ({ client, comment_id, done }: { client: string; comment_id: string; done?: boolean }) => {
    const id = await resolveClient(ctx.user, client);
    await setCommentDone(ctx.user, id, comment_id, done !== false);
    return { ok: true };
  }));

  server.registerTool("gonogo_comment", {
    title: "Répondre / commenter",
    description: "Ajoute un commentaire de l'équipe sur une créa. Créa encore chez le consultant : le client ne le voit pas. Créa chez le client, ou commentaire général (sans creative_id) : visible par le client.",
    inputSchema: { client: z.string(), creative_id: z.string().optional(), comment: z.string() },
  }, run(async ({ client, creative_id, comment }: { client: string; creative_id?: string; comment: string }) => {
    const id = await resolveClient(ctx.user, client);
    await addComment(ctx.user, id, creative_id ?? null, comment);
    return { ok: true };
  }));

  server.registerTool("gonogo_delete_creative", {
    title: "Retirer une créa",
    description: "Retire une créa du tableau du client. Seulement si la personne le demande explicitement.",
    inputSchema: { client: z.string(), creative_id: z.string() },
    annotations: { destructiveHint: true },
  }, run(async ({ client, creative_id }: { client: string; creative_id: string }) => {
    const id = await resolveClient(ctx.user, client);
    await deleteItem(ctx.user, id, creative_id);
    return { ok: true };
  }));

  return server;
}

function unauthorized(req: Request, invalid: boolean) {
  const meta = `${publicOrigin(req)}/.well-known/oauth-protected-resource`;
  return new Response(JSON.stringify({ error: invalid ? "invalid_token" : "unauthorized" }), {
    status: 401,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${meta}"${invalid ? ', error="invalid_token"' : ""}`,
    },
  });
}

async function handle(req: Request): Promise<Response> {
  const bearer = req.headers.get("authorization");
  const user = await verifyAccessToken(bearer);
  if (!user) return unauthorized(req, !!bearer);
  const server = buildServer({ user });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  // Stateless: one server per request, dropped with it.
  const res = await transport.handleRequest(req);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export async function POST(req: Request) {
  return handle(req);
}

export async function GET(req: Request) {
  // No server-initiated stream in stateless mode; still answer 401 first so clients discover OAuth.
  const user = await verifyAccessToken(req.headers.get("authorization"));
  if (!user) return unauthorized(req, !!req.headers.get("authorization"));
  return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...CORS_HEADERS, Allow: "POST", "Content-Type": "application/json" } });
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { ...CORS_HEADERS, Allow: "POST" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
