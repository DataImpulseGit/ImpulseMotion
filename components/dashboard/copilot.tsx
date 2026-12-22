"use client";

/**
 * Consultant copilot panel on /d/[id] (staff only).
 *
 * The AI streams a reply and proposes dashboard changes as ```action blocks;
 * each proposal renders as a card with Appliquer / Refuser. Applying goes
 * through the regular widget CRUD APIs (validation + ACL server-side) — the
 * AI itself never writes anything.
 *
 * Reliability contract (hardened after the multi-agent review):
 * - proposals are validated client-side BEFORE showing an Appliquer button
 * - block extraction tolerates ```action, ```json and untagged fences
 * - proposal statuses persist with the thread (survive reloads)
 * - a stream that ends without a `done` event is flagged as truncated
 * - apply successes/failures are fed back to the model on the next message
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_PAGE_ID, type ResolvedWidget } from "@/lib/dashboard-types";
import { extractProposals, FENCE_RE, parseActionBlock, proposalLabel, proposalProblem, type KnownWidget } from "@/lib/dashboard-proposals";
import { AiMarkdown } from "@/components/ai/ai-markdown";
import { AttachButton, MessageAttachments, PendingAttachments, useAttachments } from "@/components/ai/attachments";
import { ModelPicker } from "@/components/ai/model-picker";
import { AiActivity } from "@/components/ai/activity";
import { StaleBuildBanner } from "@/components/ai/stale-build";
import { AUTO_CONTINUE_PROMPT, INITIAL_ACTIVITY, MAX_AUTO_CONTINUES, reduceActivity, type ActivityState } from "@/lib/ai-activity";
import { FILES_NOTE_RE, filesNote, loadPrefs, savePrefs, DEFAULT_PREFS, type AiPrefs, type ChatFile, type ChatImage } from "@/lib/ai-chat-shared";

interface ChatMessage { role: "user" | "assistant"; content: string; images?: ChatImage[]; files?: ChatFile[] }

type ProposalStatus = "pending" | "applying" | "applied" | "refused" | "failed" | "invalid";

interface Proposal {
  key: string;
  action: Record<string, unknown>;
  status: ProposalStatus;
  error?: string;
}

const MAX_THREAD_MESSAGES = 40;

const PREFS_KEY = "copilot:prefs";

/** Strip only the fences that parsed as proposals — malformed blocks stay
 *  visible as text instead of vanishing. */
function stripProposalBlocks(content: string): string {
  return content.replace(FENCE_RE, (full, inner) => (parseActionBlock(inner) ? "" : full)).trim();
}

export function CopilotPanel({
  dashboardId, widgets: shown, range, pageId, onApplied, onClose, sheetsShareEmail,
}: {
  dashboardId: string;
  /** The widgets of the page on screen. */
  widgets: ResolvedWidget[];
  range: { since: string; until: string };
  /** Page on screen: where a new widget lands unless the proposal names another. */
  pageId: string | null;
  onApplied: () => void;
  onClose: () => void;
  /** Google account the consultant must share a Sheet with (editor) so the copilot can read it. */
  sheetsShareEmail: string;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const [input, setInput] = useState("");
  const [prefs, setPrefs] = useState<AiPrefs>(DEFAULT_PREFS);
  const [showSheetHelp, setShowSheetHelp] = useState(false);
  const [memorizing, setMemorizing] = useState(false);
  const [memoNote, setMemoNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [streamText, setStreamText] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityState>(INITIAL_ACTIVITY);
  const [startedAt, setStartedAt] = useState(0);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  // The copilot works on every page; the screen only holds one.
  const [allWidgets, setAllWidgets] = useState<KnownWidget[] | null>(null);
  const widgets: KnownWidget[] = allWidgets ?? shown;
  const loadWidgets = useCallback(async (): Promise<KnownWidget[] | null> => {
    const res = await fetch(`/api/dashboards/${dashboardId}/widgets`).catch(() => null);
    const list = res?.ok ? ((await res.json().catch(() => null))?.widgets as KnownWidget[] | undefined) : undefined;
    if (list) setAllWidgets(list);
    return list ?? null;
  }, [dashboardId]);
  useEffect(() => { void Promise.resolve().then(loadWidgets); }, [loadWidgets]);
  // Several widgets put after the same one, in one answer: each goes below the previous.
  const placedRef = useRef<Map<string, string>>(new Map());
  const [applyingAll, setApplyingAll] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  // Results of applied/refused/failed proposals, fed to the model next turn.
  const pendingNotesRef = useRef<string[]>([]);
  const busyRef = useRef(false);

  useEffect(() => {
    fetch(`/api/dashboards/${dashboardId}/assistant`)
      .then((r) => (r.ok ? r.json() : { messages: [], proposals: {} }))
      .then((j) => {
        // Never clobber a conversation already in flight in this panel.
        if (busyRef.current) return;
        const msgs: ChatMessage[] = Array.isArray(j.messages) ? j.messages : [];
        const stored: Record<string, string> = j.proposals && typeof j.proposals === "object" ? j.proposals : {};
        setMessages((current) => (current.length > 0 ? current : msgs));
        const all: Record<string, Proposal> = {};
        msgs.forEach((m, i) => {
          if (m.role !== "assistant") return;
          for (const p of extractProposals(m.content, i)) {
            const storedStatus = stored[p.key] as ProposalStatus | undefined;
            // Historic proposals without a stored status are stale — the
            // dashboard has moved on; mark them expired-as-refused.
            all[p.key] = { ...p, status: storedStatus ?? "refused" };
          }
        });
        setProposals((current) => (Object.keys(current).length > 0 ? current : all));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText]);

  useEffect(() => { setPrefs(loadPrefs(PREFS_KEY)); }, []);

  function updatePrefs(patch: Partial<AiPrefs>) {
    setPrefs((prev) => { const next = { ...prev, ...patch }; savePrefs(PREFS_KEY, next); return next; });
  }

  const att = useAttachments({ uploadUrl: `/api/dashboards/${dashboardId}/assistant/files`, disabled: busy });

  const persist = useCallback((msgs: ChatMessage[], props: Record<string, Proposal>) => {
    const statuses: Record<string, string> = {};
    for (const [key, p] of Object.entries(props)) statuses[key] = p.status === "applying" ? "pending" : p.status;
    fetch(`/api/dashboards/${dashboardId}/assistant`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: msgs.slice(-MAX_THREAD_MESSAGES), proposals: statuses }),
    }).catch(() => {});
  }, [dashboardId]);

  /** Summarise the thread into a dated note in the client's HQ project journal. */
  async function memorize() {
    if (memorizing || busy || messages.length < 2) return;
    setMemorizing(true);
    setMemoNote(null);
    try {
      const res = await fetch(`/api/dashboards/${dashboardId}/assistant/memorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: messages.slice(-MAX_THREAD_MESSAGES).map((m) => ({ role: m.role, content: m.content })) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Erreur ${res.status}`);
      setMemoNote({ ok: true, text: `Note ajoutée au journal HQ du projet « ${body.project} ».` });
      pendingNotesRef.current.push("les conclusions de la conversation ont été consignées dans le journal HQ du client");
    } catch (e) {
      setMemoNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setMemorizing(false);
    }
  }

  function copyShareEmail() {
    navigator.clipboard?.writeText(sheetsShareEmail).then(() => {
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1500);
    }).catch(() => {});
  }

  async function send() {
    const text = input.trim();
    if ((!text && !att.hasPending) || busy || att.busy) return;
    const { images, files } = att.take();
    setInput("");
    setError(null);
    setTruncated(false);
    setBusy(true);
    busyRef.current = true;
    setActivity(INITIAL_ACTIVITY);
    setStartedAt(Date.now());
    setRound(0);

    // Feed apply outcomes back so the model can correct itself.
    const notes = pendingNotesRef.current;
    pendingNotesRef.current = [];
    const body = text || (files.length ? "Voici le(s) fichier(s), analyse-les." : images.length > 1 ? "Voici des images." : "Voici une image.");
    // Uploaded documents live in the sandbox workspace: tell the model where.
    const content = (notes.length
      ? `[Résultat des propositions précédentes : ${notes.join(" ; ")}]\n\n${body}`
      : body) + filesNote(files);

    const next: ChatMessage[] = [...messages, { role: "user" as const, content, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) }];
    setMessages(next);
    setStreamText("");

    let acc = "";
    let sawDone = false;
    try {
      // A turn cut by the time budget is relaunched on the same relay session
      // (hidden « poursuite automatique » message) until the work is done.
      let turn: ChatMessage[] = next;
      for (let attempt = 0; ; attempt++) {
      let resumable = false;
      sawDone = false;
      const res = await fetch(`/api/dashboards/${dashboardId}/assistant`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: turn.slice(-MAX_THREAD_MESSAGES), model: prefs.model, effort: prefs.effort, account: prefs.account, view: { ...range, pageId, issues: shown.filter((w) => w.error).map((w) => ({ id: w.id, error: w.error })) } }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Erreur ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data: ")) continue;
          let event: Record<string, unknown>;
          try { event = JSON.parse(trimmed.slice(6)); } catch { continue; }
          setActivity((a) => reduceActivity(a, event));
          if (event.type === "delta" && typeof event.text === "string") {
            acc += event.text;
            setStreamText(acc);
          } else if (event.type === "content" && typeof event.text === "string" && !acc) {
            acc = event.text;
            setStreamText(acc);
          } else if (event.type === "done") {
            sawDone = true;
          } else if (event.type === "error" && event.resumable === true) {
            resumable = true;
          } else if (event.type === "error") {
            // Keep partial text if any — surface the error alongside.
            if (!acc.trim()) throw new Error(String(event.message ?? "Erreur IA"));
            setError(String(event.message ?? "Erreur IA"));
          }
        }
      }
      if (!(resumable || !sawDone) || attempt >= MAX_AUTO_CONTINUES) break;
      setRound(attempt + 1);
      setActivity((a) => ({ ...a, phase: "starting", tool: null, pending: [] }));
      turn = [...next, ...(acc.trim() ? [{ role: "assistant" as const, content: acc }] : []), { role: "user" as const, content: AUTO_CONTINUE_PROMPT }];
      if (acc && !acc.endsWith("\n\n")) acc += "\n\n";
      }
      if (!acc.trim()) throw new Error("Réponse vide du copilote — réessayez");
      if (!sawDone) setTruncated(true);

      const finalMsgs: ChatMessage[] = [...next, { role: "assistant" as const, content: acc }];
      setMessages(finalMsgs);
      const newProposals: Record<string, Proposal> = {};
      const known = (await loadWidgets()) ?? widgets;
      for (const p of extractProposals(acc, finalMsgs.length - 1)) {
        const invalid = proposalProblem(p.action, known);
        // Told to the model too: it corrects itself on the next message.
        if (invalid) pendingNotesRef.current.push(`"${proposalLabel(p.action, known)}" INVALIDE, non proposée au consultant : ${invalid}`);
        newProposals[p.key] = invalid
          ? { ...p, status: "invalid", error: invalid }
          : { ...p, status: "pending" };
      }
      setProposals((prev) => {
        const merged = { ...prev, ...newProposals };
        persist(finalMsgs, merged);
        return merged;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMessages(messages); // roll back the user message on failure
      setInput(text);
      att.restore(images, files);
    } finally {
      setBusy(false);
      busyRef.current = false;
      setStreamText(null);
    }
  }

  function updateProposal(key: string, patch: Partial<Proposal>) {
    setProposals((prev) => {
      const merged = { ...prev, [key]: { ...prev[key], ...patch } };
      persist(messages, merged);
      return merged;
    });
  }

  /** The page a proposal targets: its own, else the one on screen. */
  const targetPage = (a: Record<string, unknown>) => { const t = typeof a.pageId === "string" && a.pageId ? a.pageId : pageId; return t === DEFAULT_PAGE_ID ? null : t; };

  /** In order, stopping at the first failure: a widget often needs the definition proposed just before it. */
  async function applyAll(list: Proposal[]) {
    setApplyingAll(true);
    for (const p of list) if (!(await applyProposal(p, false))) break;
    setApplyingAll(false);
    onApplied();
  }

  async function applyProposal(p: Proposal, refresh = true): Promise<boolean> {
    updateProposal(p.key, { status: "applying" });
    const a = p.action;
    let res: Response;
    try {
      switch (a.action) {
        case "add_widget": {
          const slot = `${p.key.split("-")[0]}:${String(a.after)}`;
          const after = typeof a.after === "string" ? placedRef.current.get(slot) ?? a.after : undefined;
          res = await fetch(`/api/dashboards/${dashboardId}/widgets`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: a.type, title: a.title ?? null, width: a.width ?? "half", config: a.config ?? {}, pageId: targetPage(a), after }),
          });
          if (res.ok && after) { const created = (await res.clone().json().catch(() => null))?.widget?.id; if (created) placedRef.current.set(slot, created); }
          break;
        }
        case "add_page":
          res = await fetch(`/api/dashboards/${dashboardId}/pages`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: a.name, widgets: a.widgets ?? [] }),
          });
          break;
        case "rename_page":
          res = await fetch(`/api/dashboards/${dashboardId}/pages/${encodeURIComponent(String(a.pageId))}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: a.name }),
          });
          break;
        case "set_definitions": {
          const { segments, metrics, ratios, metaWindows, metaClicks } = a;
          res = await fetch(`/api/dashboards/${dashboardId}/definitions`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ segments, metrics, ratios, metaWindows, metaClicks }),
          });
          break;
        }
        case "update_widget": {
          const patch: Record<string, unknown> = {};
          if (a.title !== undefined) patch.title = a.title;
          if (a.width !== undefined) patch.width = a.width;
          if (a.config !== undefined) patch.config = a.config;
          if (typeof a.pageId === "string") patch.pageId = a.pageId;
          res = await fetch(`/api/dashboards/${dashboardId}/widgets/${a.widgetId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          });
          break;
        }
        case "remove_widget":
          res = await fetch(`/api/dashboards/${dashboardId}/widgets/${a.widgetId}`, { method: "DELETE" });
          break;
        case "reorder":
          res = await fetch(`/api/dashboards/${dashboardId}/widgets`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order: a.order }),
          });
          break;
        default:
          throw new Error(`Action non supportée : ${String(a.action)}`);
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Erreur ${res.status}`);
      }
      pendingNotesRef.current.push(`"${proposalLabel(a, widgets)}" appliquée avec succès`);
      updateProposal(p.key, { status: "applied" });
      void loadWidgets();
      if (refresh) onApplied();
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      pendingNotesRef.current.push(`"${proposalLabel(a, widgets)}" a ÉCHOUÉ : ${message}`);
      updateProposal(p.key, { status: "failed", error: message });
      return false;
    }
  }

  function refuseProposal(p: Proposal) {
    pendingNotesRef.current.push(`"${proposalLabel(p.action, widgets)}" refusée par le consultant`);
    updateProposal(p.key, { status: "refused" });
  }

  const filesBase = `/api/dashboards/${dashboardId}/assistant/files`;

  function renderMessage(m: ChatMessage, i: number) {
    if (m.role === "user") {
      return (
        <div key={i} className="ml-8 bg-ui-accent-soft border border-ui-accent rounded-xl px-3 py-2 text-sm text-ui-fg whitespace-pre-wrap">
          <MessageAttachments images={m.images} files={m.files} />
          {m.content.replace(/^\[Résultat des propositions précédentes[^\]]*\]\n\n/, "").replace(FILES_NOTE_RE, "")}
        </div>
      );
    }
    const clean = stripProposalBlocks(m.content);
    const msgProposals = Object.values(proposals).filter((p) => p.key.startsWith(`${i}-`));
    const waiting = msgProposals.filter((p) => p.status === "pending");
    return (
      <div key={i} className="mr-4 space-y-2">
        {clean && (
          <AiMarkdown content={clean} filesBase={filesBase} className="prose ui-prose prose-sm max-w-none text-ui-fg2 bg-ui-card border border-ui-line rounded-xl px-3 py-2" />
        )}
        {(waiting.length > 1 || (applyingAll && waiting.length > 0)) && (
          <button type="button" disabled={applyingAll || busy} onClick={() => void applyAll(waiting)} className="w-full px-3 py-2 rounded-lg text-xs font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent disabled:opacity-50">
            {applyingAll ? "Application…" : `Tout appliquer (${waiting.length})`}
          </button>
        )}
        {msgProposals.map((p) => (
          <div key={p.key} className={`bg-ui-card border rounded-xl px-3 py-2 ${p.status === "invalid" ? "border-amber-800/60" : "border-ui-accent"}`}>
            <div className="text-xs font-medium text-ui-accent-ink">{proposalLabel(p.action, widgets)}</div>
            <details className="mt-1">
              <summary className="text-[10px] text-ui-muted cursor-pointer">Détail</summary>
              <pre className="text-[10px] text-ui-muted mt-1 overflow-x-auto">{JSON.stringify(p.action, null, 1)}</pre>
            </details>
            {p.status === "invalid" ? (
              <div className="text-[11px] mt-1 text-amber-400">
                Proposition invalide : {p.error}. Écrivez « corrige » : le copilote connaît l&apos;erreur.
              </div>
            ) : p.status === "pending" || p.status === "applying" ? (
              <div className="flex gap-2 mt-2">
                <button
                  type="button"
                  disabled={p.status === "applying" || applyingAll}
                  onClick={() => applyProposal(p)}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent disabled:opacity-50"
                >
                  {p.status === "applying" ? "Application…" : "Appliquer"}
                </button>
                <button
                  type="button"
                  onClick={() => refuseProposal(p)}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium bg-ui-raised hover:bg-ui-line-strong text-ui-fg2"
                >
                  Refuser
                </button>
              </div>
            ) : (
              <div className={`text-[11px] mt-1 ${p.status === "applied" ? "text-emerald-400" : p.status === "failed" ? "text-red-400" : "text-ui-muted"}`}>
                {p.status === "applied" ? "✓ Appliqué — le dashboard est à jour" : p.status === "failed" ? `Échec : ${p.error}` : "Refusé"}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <aside className="fixed right-0 top-14 bottom-0 w-full sm:w-[420px] bg-ui-bg border-l border-ui-line flex flex-col z-[70] shadow-2xl">
      <div className="px-4 py-3 border-b border-ui-line space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-medium text-ui-fg">Copilote IA</h2>
            <p className="text-[11px] text-ui-muted">Propose des widgets — rien n&apos;est appliqué sans validation</p>
          </div>
          <div className="flex items-center gap-2">
            {messages.length >= 2 && (
              <button
                type="button"
                onClick={memorize}
                disabled={memorizing || busy}
                title="Résume les conclusions de cette conversation dans le journal HQ du client"
                className="px-2 py-1 rounded-md text-[11px] font-medium bg-ui-card border border-ui-line text-ui-fg2 hover:text-ui-fg hover:border-ui-accent disabled:opacity-50"
              >
                {memorizing ? "Mémorisation…" : "Mémoriser dans HQ"}
              </button>
            )}
            <button type="button" onClick={onClose} className="text-ui-muted hover:text-ui-fg text-sm">✕</button>
          </div>
        </div>
        {memoNote && (
          <div className={`text-[11px] rounded-md px-2 py-1 border ${memoNote.ok ? "text-emerald-300 bg-emerald-950/30 border-emerald-900/50" : "text-amber-300 bg-amber-950/30 border-amber-900/50"}`}>
            {memoNote.text}
          </div>
        )}
        <ModelPicker prefs={prefs} onChange={updatePrefs} disabled={busy} idPrefix="copilot" />
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        <StaleBuildBanner />
        {messages.length === 0 && !streamText && (
          <div className="text-xs text-ui-muted bg-ui-card border border-ui-line rounded-xl px-3 py-3 space-y-1.5">
            <p>
              Exemples : « Ajoute les 8 meilleures créas avec dépense, leads et CPL sous chaque visuel »,
              « Remplace la colonne ROAS par le coût par lead », « Tableau par ensemble de publicités »,
              « Crée une page Meta ».
            </p>
            <p>
              Joignez des images, Excel, CSV, PDF ou Word avec le trombone, en les collant ou en les déposant :
              l&apos;IA les analyse avec Python et peut produire graphiques et exports.
              Un Google Sheet vivant ? Partagez-le avec <span className="text-ui-fg2">{sheetsShareEmail}</span> puis collez le lien.
            </p>
          </div>
        )}
        {messages.map(renderMessage)}
        {streamText !== null && (
          <div className="mr-4 bg-ui-card border border-ui-line rounded-xl px-3 py-2 text-sm text-ui-fg2 whitespace-pre-wrap">
            {streamText}
            <AiActivity state={activity} startedAt={startedAt} round={round} className={streamText ? "mt-2" : undefined} />
          </div>
        )}
        {truncated && (
          <div className="text-[11px] text-amber-400 bg-amber-950/30 border border-amber-900/40 rounded-lg px-3 py-2">
            La réponse a peut-être été interrompue — si une proposition manque, redemandez-la.
          </div>
        )}
        {error && <div className="text-xs text-red-400">{error}</div>}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); send(); }}
        onDragOver={att.onDragOver}
        onDrop={att.onDrop}
        className="p-3 border-t border-ui-line space-y-2"
      >
        {showSheetHelp && (
          <div className="text-[11px] text-ui-fg2 bg-ui-card border border-ui-accent rounded-lg px-3 py-2 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <div className="font-medium text-ui-accent-ink">Partager un Excel ou un CSV</div>
              <button type="button" onClick={() => setShowSheetHelp(false)} className="text-ui-muted hover:text-ui-fg">✕</button>
            </div>
            <ol className="list-decimal pl-4 space-y-0.5 text-ui-fg2">
              <li>Importez le fichier dans Google Sheets (Fichier → Importer).</li>
              <li>
                Partagez la feuille avec{" "}
                <button type="button" onClick={copyShareEmail} title="Copier l'adresse" className="font-mono text-ui-fg hover:text-ui-fg underline decoration-dotted">
                  {sheetsShareEmail}
                </button>{" "}
                en <span className="text-ui-fg">Éditeur</span>.{copiedEmail && <span className="text-emerald-400"> Copié</span>}
              </li>
              <li>Collez le lien de la feuille ici, avec le nom de l&apos;onglet à lire.</li>
            </ol>
          </div>
        )}
        <PendingAttachments att={att} />
        {att.error && <div className="text-[11px] text-amber-400">{att.error}</div>}
        <div className="flex gap-2">
          <AttachButton att={att} disabled={busy} />
          <button
            type="button"
            onClick={() => setShowSheetHelp((v) => !v)}
            title="Partager un Google Sheet vivant avec le copilote"
            aria-label="Aide Google Sheets"
            className="px-2.5 py-2 rounded-lg text-sm bg-ui-card border border-ui-line text-ui-fg2 hover:text-ui-fg hover:border-ui-line-strong"
          >
            ▦
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={att.onPaste}
            placeholder={att.hasPending ? "Que faire de ces fichiers ?" : "Demandez un ajout, une analyse…"}
            disabled={busy}
            className="flex-1 min-w-0 px-3 py-2 rounded-lg text-sm bg-ui-card border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={busy || att.busy || (!input.trim() && !att.hasPending)}
            className="px-3 py-2 rounded-lg text-sm font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent disabled:opacity-50"
          >
            {busy ? "…" : "Envoyer"}
          </button>
        </div>
      </form>
    </aside>
  );
}
