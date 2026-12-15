"use client";

/**
 * Owner's page: the state of the server's connections, the button that signs
 * HQ in again, and Claude to explain what is wrong. The conversation is kept
 * in the page only: nothing of it is stored.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Send, Square } from "lucide-react";
import { AiMarkdown } from "@/components/ai/ai-markdown";
import { Card, PageHeader, Pill } from "@/components/ui/surface";
import type { Connection, ConnectionsStatus } from "@/lib/relay-connections";

type Message = { role: "user" | "assistant"; content: string };
const START = "/api/admin/connections/start";
const SUGGESTIONS = ["Qu'est-ce qui est en panne ?", "Pourquoi HQ s'est déconnecté ?", "Le Drive marche-t-il ?"];

export function ConnectionsPage({ justReconnected, error: initialError }: { justReconnected: boolean; error: string | null }) {
  const [status, setStatus] = useState<ConnectionsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/connections${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `Erreur ${res.status}`);
      setStatus(json as ConnectionsStatus);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    // Reading the result once: a reload must not announce it again.
    if (justReconnected || initialError) window.history.replaceState(null, "", "/admin/connexions");
    const t = window.setTimeout(() => void load(justReconnected), 0);
    return () => window.clearTimeout(t);
  }, [load, justReconnected, initialError]);

  const list = status?.connections ?? [];
  const down = list.filter((c) => !c.ok);
  const sorted = [...down, ...list.filter((c) => c.ok)];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Connexions"
        subtitle="Les services branchés sur le serveur. Cette page n'est visible que par vous."
        action={
          <button type="button" onClick={() => void load(true)} disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg border border-ui-line bg-ui-card px-3 py-1.5 text-xs font-medium text-ui-fg2 hover:bg-ui-raised disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> {loading ? "Vérification…" : "Revérifier"}
          </button>
        }
      />
      {justReconnected && <p role="status" className="rounded-lg border border-emerald-500/40 px-4 py-3 text-sm text-ui-fg">HQ est reconnecté.</p>}
      {(initialError || error) && <p role="alert" className="rounded-lg border border-red-500/40 px-4 py-3 text-sm text-ui-fg">{initialError || error}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <div className="border-b border-ui-line px-5 py-3 text-sm font-medium">
            {!status ? "Vérification des services…" : down.length === 0 ? "Tout est connecté" : `${down.length} service${down.length > 1 ? "s" : ""} en panne`}
          </div>
          <ul className="divide-y divide-ui-line">{sorted.map((c) => <Row key={c.id} c={c} />)}</ul>
        </Card>
        <Assistant onTurnEnd={() => void load(false)} />
      </div>
    </div>
  );
}

function Row({ c }: { c: Connection }) {
  return (
    <li className="flex items-start justify-between gap-4 px-5 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm font-medium text-ui-fg">{c.name}<Pill tone={c.ok ? "emerald" : "red"}>{c.ok ? "Connecté" : "En panne"}</Pill></div>
        <p className="mt-0.5 text-xs text-ui-muted">{c.what}</p>
        {!c.ok && <p className="mt-1 text-xs text-ui-fg2">{c.detail}{c.hint ? `. ${c.hint}` : ""}</p>}
      </div>
      {c.reconnect && (
        // A plain link: the sign-in leaves the application and comes back here.
        <a href={START} className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium ${c.ok ? "border border-ui-line text-ui-fg2 hover:bg-ui-raised" : "bg-ui-accent text-ui-fg"}`}>Reconnecter</a>
      )}
    </li>
  );
}

function Assistant({ onTurnEnd }: { onTurnEnd: () => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (messages.length) end.current?.scrollIntoView({ block: "nearest" }); }, [messages]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;
    const history: Message[] = [...messages, { role: "user", content }];
    const show = (answer: string) => setMessages([...history, { role: "assistant", content: answer }]);
    setDraft(""); setBusy(true); show("");
    const ctl = new AbortController();
    abort.current = ctl;
    let answer = "";
    let failure: string | null = null;
    try {
      const res = await fetch("/api/admin/connections/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: history }), signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `Erreur ${res.status}`);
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
          if (!line.startsWith("data:")) continue;
          let e: { type?: string; text?: string; message?: string };
          try { e = JSON.parse(line.slice(5)); } catch { continue; }
          if (e.type === "delta" && e.text) { answer += e.text; show(answer); }
          else if (e.type === "content" && e.text && !answer) { answer = e.text; show(answer); }
          else if (e.type === "error") failure = e.message ?? "Erreur du relais.";
        }
      }
    } catch (e) { if (!ctl.signal.aborted) failure = e instanceof Error ? e.message : String(e); }
    if (failure) show(`${answer ? `${answer}\n\n` : ""}**Réponse interrompue :** ${failure}`);
    else if (!answer) show(ctl.signal.aborted ? "Arrêté." : "Aucune réponse. Réessayez.");
    setBusy(false);
    onTurnEnd();
  }

  return (
    <Card className="flex min-h-[420px] flex-col">
      <div className="border-b border-ui-line px-5 py-3 text-sm font-medium">Claude</div>
      <div className="max-h-[520px] flex-1 space-y-4 overflow-y-auto px-5 py-4" aria-live="polite">
        {messages.length === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-ui-fg2">Je vérifie les connexions, je lis les erreurs du serveur et je vous dis quoi faire. Je ne modifie rien.</p>
            <div className="flex flex-wrap gap-2">{SUGGESTIONS.map((s) => <button key={s} type="button" onClick={() => void send(s)} className="rounded-full border border-ui-line px-3 py-1 text-xs text-ui-fg2 hover:bg-ui-raised">{s}</button>)}</div>
          </div>
        )}
        {messages.map((m, i) => m.role === "user"
          ? <p key={i} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-xl bg-ui-raised px-3 py-2 text-sm text-ui-fg">{m.content}</p>
          : m.content
            ? <AiMarkdown key={i} content={m.content} filesBase={null} className="prose prose-sm max-w-none text-sm text-ui-fg dark:prose-invert" />
            : <p key={i} className="text-sm text-ui-muted">Je regarde…</p>)}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(draft); }} className="flex items-end gap-2 border-t border-ui-line p-3">
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} aria-label="Message à Claude" placeholder="Demandez à Claude…"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }}
          className="max-h-32 flex-1 resize-none rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-fg outline-none focus:border-ui-accent" />
        {busy
          ? <button type="button" onClick={() => abort.current?.abort()} aria-label="Arrêter" className="rounded-lg border border-ui-line p-2 text-ui-fg2"><Square className="h-4 w-4" /></button>
          : <button type="submit" disabled={!draft.trim()} aria-label="Envoyer" className="rounded-lg bg-ui-accent p-2 text-ui-fg disabled:opacity-40"><Send className="h-4 w-4" /></button>}
      </form>
    </Card>
  );
}
