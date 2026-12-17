"use client";

import { useEffect, useState, useCallback, use } from "react";
import Link from "next/link";
import { Card, Pill } from "@/components/ui/surface";
import { BotMcpSection } from "@/components/admin/bot-mcp-section";

type BotSources = {
  meta?: boolean;
  google?: boolean;
  tiktok?: boolean;
  ga4PropertyId?: string;
  data?: boolean;
  /** Fichiers CSV / Excel / Sheets déposés dans le dossier Drive du client. */
  files?: boolean;
};
type Dashboard = {
  id: string;
  name: string;
  metaAccountId: string | null;
  googleCustomerId: string | null;
  /** Comptes TikTok Ads rattachés au client (ses sources). */
  tiktokAccounts: number;
  ownerEmail: string | null;
};
type Bot = {
  id: string;
  enabled: boolean;
  name: string;
  clientKey: string;
  businessContext: string;
  sources: BotSources;
  /** Identifiant du dossier Google Drive où le consultant dépose les fichiers de données. */
  driveFolderId: string | null;
  lastIngestAt: string | null;
  lastIngestRows: number | null;
  /** Messages par jour pour ce bot ; null = défaut de l'agence (Admin → Quotas), 0 = illimité. */
  dailyMessages: number | null;
  updatedAt: string;
};
type Access = { userId: string; email: string | null; name: string | null; role: string; createdAt: string; dashboardHidden: boolean };
type Payload = {
  dashboard: Dashboard;
  bot: Bot | null;
  accesses: Access[];
  ingestConfigured: boolean;
  suggestedClientKey: string;
};

type FormState = {
  enabled: boolean;
  name: string;
  clientKey: string;
  businessContext: string;
  sources: BotSources;
  /** Lien ou identifiant du dossier Drive (normalisé en identifiant par l'API). */
  driveFolderId: string;
  /** "" = défaut de l'agence, "0" = illimité, sinon le nombre de messages par jour. */
  dailyMessages: string;
};

type DatasetColumn = { name: string; type: "text" | "number" | "date"; sample?: string | null };
type DatasetSummary = {
  clientKey: string;
  datasetKey: string;
  name: string;
  description: string | null;
  columns: DatasetColumn[];
  rowCount: number;
  source: { driveFileId?: string; fileName?: string; mimeType?: string; modifiedTime?: string; folderId?: string };
  lastError: string | null;
  loadedAt: string | null;
  updatedAt: string | null;
};

const inputCls =
  "px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";
const sectionTitleCls = "text-sm font-medium mb-3 text-ui-fg";
const primaryBtnCls =
  "px-4 py-2 rounded-lg font-medium text-sm bg-ui-accent hover:brightness-110 text-ui-on-accent transition-colors disabled:opacity-50";
const secondaryBtnCls =
  "px-4 py-2 rounded-lg font-medium text-sm bg-ui-accent-soft hover:bg-ui-accent-soft text-ui-accent-ink border border-ui-accent transition-colors disabled:opacity-50";
const dangerBtnCls =
  "text-xs px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30 transition-colors";

const CONTEXT_HELP =
  "Ce que le bot doit savoir du client : produits et gammes, positionnement, KPI cibles (ROAS, CPA, panier moyen), saisonnalité, canaux, vocabulaire interne, ce qu'il ne doit pas aborder…";

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

function formToState(bot: Bot | null, dashboard: Dashboard, suggestedClientKey: string): FormState {
  if (bot) {
    return {
      enabled: bot.enabled,
      name: bot.name,
      clientKey: bot.clientKey,
      businessContext: bot.businessContext,
      // Sans compte TikTok rattaché, le bot ne lit rien de TikTok : la case s'affiche décochée.
      sources: { ...bot.sources, tiktok: Boolean(bot.sources.tiktok) && dashboard.tiktokAccounts > 0 },
      driveFolderId: bot.driveFolderId ?? "",
      dailyMessages: bot.dailyMessages === null || bot.dailyMessages === undefined ? "" : String(bot.dailyMessages),
    };
  }
  return {
    enabled: false,
    name: "Assistant",
    clientKey: suggestedClientKey,
    businessContext: "",
    sources: {
      meta: Boolean(dashboard.metaAccountId),
      google: Boolean(dashboard.googleCustomerId),
      data: false,
    },
    driveFolderId: "",
    dailyMessages: "",
  };
}

const COLUMN_TYPE_LABEL: Record<DatasetColumn["type"], string | null> = { text: null, number: "nombre", date: "date" };

/** Résumé lisible des colonnes : « ca (nombre), magasin, semaine (date) +3 ». */
function summarizeColumns(columns: DatasetColumn[], max = 8): string {
  if (!columns.length) return "—";
  const shown = columns.slice(0, max).map((c) => {
    const t = COLUMN_TYPE_LABEL[c.type];
    return t ? `${c.name} (${t})` : c.name;
  });
  const rest = columns.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest}` : shown.join(", ");
}

function CopyButton({ value, label = "Copier" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      className="text-[11px] px-2 py-0.5 rounded border border-ui-line-strong text-ui-fg2 hover:text-ui-fg hover:border-ui-line-strong transition-colors"
    >
      {copied ? "Copié" : label}
    </button>
  );
}

export default function AdminBotDetailPage({ params }: { params: Promise<{ dashboardId: string }> }) {
  const { dashboardId } = use(params);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const [accessEmail, setAccessEmail] = useState("");
  const [accessName, setAccessName] = useState("");
  const [accessShowDashboard, setAccessShowDashboard] = useState(true);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [lastGranted, setLastGranted] = useState<{ email: string; password?: string; created: boolean } | null>(null);

  const [folderBusy, setFolderBusy] = useState(false);
  const [folderStatus, setFolderStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [datasetsRefresh, setDatasetsRefresh] = useState(0);

  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<{ token: string; ingestUrl: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/bots/${dashboardId}`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLoadError(json.error || "Erreur API");
      setLoading(false);
      return;
    }
    const payload = json as Payload;
    setData(payload);
    setForm((prev) => prev ?? formToState(payload.bot, payload.dashboard, payload.suggestedClientKey));
    setLoading(false);
  }, [dashboardId]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setSaveStatus(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: form.enabled,
        name: form.name,
        clientKey: form.clientKey,
        businessContext: form.businessContext,
        sources: form.sources,
        driveFolderId: form.driveFolderId,
        dailyMessages: form.dailyMessages.trim() === "" ? null : Math.max(0, Math.round(Number(form.dailyMessages) || 0)),
      }),
    });
    const json = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setSaveStatus({ tone: "error", text: json.error || "Enregistrement échoué" });
      return;
    }
    setSaveStatus({ tone: "ok", text: "Enregistré" });
    setData((prev) =>
      prev
        ? { ...prev, bot: json.bot, accesses: json.accesses, ingestConfigured: json.ingestConfigured }
        : prev,
    );
    setForm(formToState(json.bot, data!.dashboard, json.bot.clientKey));
  }

  /** Enregistre seulement le dossier Drive (la section est hors du formulaire principal). */
  async function saveFolder() {
    if (!form) return;
    setFolderBusy(true);
    setFolderStatus(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ driveFolderId: form.driveFolderId.trim() }),
    });
    const json = await res.json().catch(() => ({}));
    setFolderBusy(false);
    if (!res.ok) {
      setFolderStatus({ tone: "error", text: json.error || "Enregistrement échoué" });
      return;
    }
    const nextBot = json.bot as Bot;
    setFolderStatus({ tone: "ok", text: nextBot.driveFolderId ? "Dossier enregistré" : "Dossier retiré" });
    setData((prev) =>
      prev ? { ...prev, bot: nextBot, accesses: json.accesses, ingestConfigured: json.ingestConfigured } : prev,
    );
    setForm((prev) => (prev ? { ...prev, driveFolderId: nextBot.driveFolderId ?? "" } : prev));
    setDatasetsRefresh((n) => n + 1);
  }

  async function grantAccess(e: React.FormEvent) {
    e.preventDefault();
    setAccessBusy(true);
    setAccessError(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: accessEmail, name: accessName || undefined, showDashboard: accessShowDashboard }),
    });
    const json = await res.json().catch(() => ({}));
    setAccessBusy(false);
    if (!res.ok) {
      setAccessError(json.error || "Erreur");
      return;
    }
    setLastGranted({ email: json.user.email, password: json.tempPassword, created: Boolean(json.created) });
    setAccessEmail("");
    setAccessName("");
    load();
  }

  async function revokeAccess(userId: string, email: string | null) {
    if (!confirm(`Retirer l'accès de ${email ?? userId} ?`)) return;
    const res = await fetch(`/api/admin/bots/${dashboardId}/access/${userId}`, { method: "DELETE" });
    if (res.ok) load();
  }

  async function toggleDashboard(a: Access) {
    const res = await fetch(`/api/dashboards/${dashboardId}/members`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: a.userId, dashboardHidden: !a.dashboardHidden }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAccessError(json.error || "Erreur");
      return;
    }
    setAccessError(null);
    load();
  }

  async function issueToken() {
    if (data?.ingestConfigured && !confirm("Régénérer le token révoque l'ancien : n8n devra être mis à jour. Continuer ?")) return;
    setTokenBusy(true);
    setTokenError(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}/ingest-token`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    setTokenBusy(false);
    if (!res.ok) {
      setTokenError(json.error || "Erreur");
      return;
    }
    setIssuedToken({ token: json.token, ingestUrl: json.ingestUrl });
    setData((prev) => (prev ? { ...prev, ingestConfigured: true } : prev));
  }

  if (loading) return <div className="text-sm text-ui-muted">Chargement…</div>;
  if (loadError || !data || !form) return <div className="text-sm text-red-400">{loadError ?? "Client introuvable"}</div>;

  const { dashboard, bot, accesses } = data;
  const sources = form.sources;

  return (
    <div className="space-y-8">
      <div>
        <Link href="/admin/bots" className="text-xs text-ui-fg2 hover:text-ui-fg hover:underline">
          ← Bots clients
        </Link>
        <div className="flex items-start justify-between gap-4 mt-2 flex-wrap">
          <div>
            <h1 className="text-2xl font-medium text-ui-fg">{dashboard.name}</h1>
            <div className="text-xs mt-1 text-ui-muted flex items-center gap-2 flex-wrap">
              <span>{dashboard.ownerEmail ?? "—"}</span>
              {!bot ? <Pill>Non configuré</Pill> : bot.enabled ? <Pill tone="emerald">Actif</Pill> : <Pill tone="amber">Inactif</Pill>}
              {dashboard.metaAccountId && <Pill tone="blue">Meta {dashboard.metaAccountId}</Pill>}
              {dashboard.googleCustomerId && <Pill tone="blue">Google {dashboard.googleCustomerId}</Pill>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link href={`/portfolio/${dashboard.id}`} className={secondaryBtnCls}>
              Fiche client
            </Link>
            {bot && (
              <Link
                href={`/bot/${bot.id}`}
                className={primaryBtnCls}
                title={bot.enabled ? undefined : "Le bot est inactif : les clients ne le voient pas, vous pouvez quand même l'essayer"}
              >
                {bot.enabled ? "Tester le bot" : "Ouvrir en mode test"}
              </Link>
            )}
          </div>
        </div>
      </div>

      <section>
        <h2 className={sectionTitleCls}>Configuration</h2>
        <Card padded>
          <form onSubmit={save} className="flex flex-col gap-4">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="accent-ui-accent w-4 h-4"
              />
              <span className="text-sm text-ui-fg font-medium">Bot activé</span>
              <span className="text-xs text-ui-muted">Désactivé : invisible pour les clients, même avec un accès.</span>
            </label>

            <label className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-ui-fg font-medium">Quota journalier</span>
              <input
                type="number"
                min={0}
                value={form.dailyMessages}
                onChange={(e) => setForm({ ...form, dailyMessages: e.target.value })}
                placeholder="défaut agence"
                className={`${inputCls} w-36`}
              />
              <span className="text-xs text-ui-muted">messages par jour, tous les utilisateurs du bot ensemble · vide = défaut de l&apos;agence (Admin → Quotas), 0 = illimité.</span>
            </label>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-ui-fg2">Nom affiché</span>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  maxLength={80}
                  className={inputCls}
                  placeholder="Assistant"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-ui-fg2">
                  Clé client <span className="text-ui-muted">(client_key de l&apos;entrepôt e-commerce)</span>
                </span>
                <input
                  type="text"
                  value={form.clientKey}
                  onChange={(e) => setForm({ ...form, clientKey: e.target.value.toLowerCase() })}
                  required
                  pattern="[a-z0-9][a-z0-9_-]{1,39}"
                  title="2 à 40 caractères : minuscules, chiffres, - ou _"
                  className={`${inputCls} font-mono`}
                  placeholder="lpev"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs text-ui-fg2">Contexte métier</span>
              <textarea
                value={form.businessContext}
                onChange={(e) => setForm({ ...form, businessContext: e.target.value })}
                rows={12}
                maxLength={20000}
                className={`${inputCls} min-h-[220px] leading-relaxed`}
                placeholder={CONTEXT_HELP}
              />
              <span className="text-[11px] text-ui-muted">{CONTEXT_HELP}</span>
            </label>

            <fieldset className="flex flex-col gap-2">
              <legend className="text-xs text-ui-fg2 mb-1">Sources accessibles au bot</legend>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <SourceToggle
                  checked={Boolean(sources.meta)}
                  onChange={(v) => setForm({ ...form, sources: { ...sources, meta: v } })}
                  label="Meta Ads"
                  hint={dashboard.metaAccountId ? `Compte ${dashboard.metaAccountId}` : "Aucun compte Meta sur ce dashboard"}
                  disabled={!dashboard.metaAccountId}
                />
                <SourceToggle
                  checked={Boolean(sources.google)}
                  onChange={(v) => setForm({ ...form, sources: { ...sources, google: v } })}
                  label="Google Ads"
                  hint={dashboard.googleCustomerId ? `Compte ${dashboard.googleCustomerId}` : "Aucun compte Google Ads sur ce dashboard"}
                  disabled={!dashboard.googleCustomerId}
                />
                <SourceToggle
                  checked={Boolean(sources.tiktok)}
                  onChange={(v) => setForm({ ...form, sources: { ...sources, tiktok: v } })}
                  label="TikTok Ads"
                  hint={
                    dashboard.tiktokAccounts
                      ? dashboard.tiktokAccounts > 1 ? `${dashboard.tiktokAccounts} comptes rattachés` : "1 compte rattaché"
                      : "Rattachez d'abord un compte TikTok Ads à ce client, dans ses sources"
                  }
                  disabled={!dashboard.tiktokAccounts}
                />
                <SourceToggle
                  checked={Boolean(sources.data)}
                  onChange={(v) => setForm({ ...form, sources: { ...sources, data: v } })}
                  label="Données e-commerce"
                  hint="Commandes réelles (entrepôt client_data, alimenté par n8n)"
                />
                <SourceToggle
                  checked={Boolean(sources.files)}
                  onChange={(v) => setForm({ ...form, sources: { ...sources, files: v } })}
                  label="Fichiers de données"
                  hint={
                    form.driveFolderId.trim()
                      ? "Fichiers du dossier Drive du client + import CSV / Excel par le client depuis le chat"
                      : "Import CSV / Excel par le client depuis le chat (dossier Drive facultatif, ci-dessous)"
                  }
                />
                <label className="flex flex-col gap-1 bg-ui-bg border border-ui-line rounded-lg px-3 py-2">
                  <span className="text-sm text-ui-fg">GA4</span>
                  <input
                    type="text"
                    value={sources.ga4PropertyId ?? ""}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      const next = { ...sources };
                      if (v) next.ga4PropertyId = v;
                      else delete next.ga4PropertyId;
                      setForm({ ...form, sources: next });
                    }}
                    className={`${inputCls} !py-1 text-xs font-mono`}
                    placeholder="Property ID (ex : 123456789) — vide = désactivé"
                  />
                </label>
              </div>
            </fieldset>

            <div className="flex items-center gap-3">
              <button type="submit" disabled={saving} className={primaryBtnCls}>
                {saving ? "Enregistrement…" : bot ? "Enregistrer" : "Créer le bot"}
              </button>
              {saveStatus && (
                <span className={`text-xs ${saveStatus.tone === "ok" ? "text-emerald-400" : "text-red-400"}`}>
                  {saveStatus.text}
                </span>
              )}
              {bot && <span className="text-[11px] text-ui-muted">Modifié le {formatDate(bot.updatedAt)}</span>}
            </div>
          </form>
        </Card>
      </section>

      <section>
        <h2 className={sectionTitleCls}>Accès</h2>
        {!bot ? (
          <p className="text-sm text-ui-muted">Créez le bot pour pouvoir donner des accès.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-ui-muted">
              Les admins et consultants ont accès à tous les bots actifs. Les accès ci-dessous concernent les clients.
            </p>

            {lastGranted && (
              <Card padded className="border-emerald-900/40 bg-emerald-500/5">
                <div className="text-sm font-medium text-emerald-300 mb-1">
                  {lastGranted.created ? "Compte créé et accès accordé" : "Accès accordé"}
                </div>
                <div className="text-xs text-ui-fg2">
                  Email : <code className="text-ui-fg">{lastGranted.email}</code>
                </div>
                {lastGranted.password ? (
                  <>
                    <div className="text-xs text-ui-fg2 mt-0.5 flex items-center gap-2">
                      Mot de passe temporaire :
                      <code className="px-2 py-0.5 rounded bg-ui-bg text-ui-fg">{lastGranted.password}</code>
                      <CopyButton value={lastGranted.password} />
                    </div>
                    <div className="text-xs mt-2 text-ui-muted">Notez-le maintenant — il ne sera plus affiché.</div>
                  </>
                ) : (
                  <div className="text-xs mt-1 text-ui-muted">Utilisateur déjà existant : ses identifiants sont inchangés.</div>
                )}
                <button onClick={() => setLastGranted(null)} className="mt-2 text-xs text-ui-fg2 hover:text-ui-fg underline">
                  Fermer
                </button>
              </Card>
            )}

            {accesses.length === 0 ? (
              <p className="text-sm text-ui-muted">Aucun accès client.</p>
            ) : (
              accesses.map((a) => (
                <Card key={a.userId} padded className="!p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <Pill tone={a.role === "client" ? "default" : "blue"}>{a.role}</Pill>
                    <div className="min-w-0">
                      <div className="text-sm text-ui-fg truncate">{a.email ?? a.userId}</div>
                      <div className="text-[11px] text-ui-muted">
                        {a.name ? `${a.name} · ` : ""}accès depuis le {formatDate(a.createdAt)}
                        {a.role === "client" && (a.dashboardHidden ? " · assistant seul (dashboard masqué)" : " · voit aussi le dashboard")}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {a.role === "client" && (
                      <label className="flex items-center gap-1.5 text-xs text-ui-fg2 cursor-pointer" title="Le client voit aussi le dashboard en plus de l'assistant IA">
                        <input type="checkbox" checked={!a.dashboardHidden} onChange={() => toggleDashboard(a)} className="accent-ui-accent" />
                        Dashboard
                      </label>
                    )}
                    <Link href={`/admin/users/${a.userId}`} className="text-xs text-ui-fg2 hover:text-ui-fg underline">
                      Fiche
                    </Link>
                    <button onClick={() => revokeAccess(a.userId, a.email)} className={dangerBtnCls}>
                      Retirer
                    </button>
                  </div>
                </Card>
              ))
            )}

            <Card padded>
              <form onSubmit={grantAccess} className="flex flex-col gap-3">
                <div className="text-xs text-ui-fg2">
                  Donner accès à un email — si l&apos;utilisateur n&apos;existe pas, un compte client est créé avec un mot de passe temporaire.
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <input
                    type="email"
                    value={accessEmail}
                    onChange={(e) => setAccessEmail(e.target.value)}
                    required
                    placeholder="email@client.com"
                    className={`${inputCls} md:col-span-2`}
                  />
                  <input
                    type="text"
                    value={accessName}
                    onChange={(e) => setAccessName(e.target.value)}
                    placeholder="Nom (optionnel, si création)"
                    className={inputCls}
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-ui-fg2 cursor-pointer">
                  <input type="checkbox" checked={accessShowDashboard} onChange={(e) => setAccessShowDashboard(e.target.checked)} className="accent-ui-accent" />
                  Le client voit aussi le dashboard (décoché : assistant IA seulement)
                </label>
                {accessError && <p className="text-xs text-red-400">{accessError}</p>}
                <button type="submit" disabled={accessBusy} className={`${secondaryBtnCls} self-start`}>
                  {accessBusy ? "Attribution…" : "Donner accès"}
                </button>
              </form>
            </Card>
          </div>
        )}
      </section>

      <BotFeedbackSection dashboardId={dashboardId} />

      <BotMcpSection dashboardId={dashboardId} hasBot={Boolean(bot)} />

      <section>
        <h2 className={sectionTitleCls}>Alimentation des données e-commerce</h2>
        {!bot ? (
          <p className="text-sm text-ui-muted">Créez le bot pour générer un token d&apos;ingestion.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Card padded className="!p-3">
                <div className="text-[11px] text-ui-muted ">Token d&apos;ingestion</div>
                <div className="text-sm text-ui-fg mt-1">
                  {data.ingestConfigured ? <Pill tone="emerald">Configuré</Pill> : <Pill tone="amber">Aucun</Pill>}
                </div>
              </Card>
              <Card padded className="!p-3">
                <div className="text-[11px] text-ui-muted ">Dernier ingest</div>
                <div className="text-sm text-ui-fg mt-1">{formatDate(bot.lastIngestAt)}</div>
              </Card>
              <Card padded className="!p-3">
                <div className="text-[11px] text-ui-muted ">Lignes reçues</div>
                <div className="text-sm text-ui-fg mt-1">{bot.lastIngestRows ?? "—"}</div>
              </Card>
            </div>

            {issuedToken && (
              <Card padded className="border-emerald-900/40 bg-emerald-500/5">
                <div className="text-sm font-medium text-emerald-300 mb-2">Token généré — à copier dans n8n</div>
                <div className="text-xs text-ui-fg2 flex items-center gap-2 flex-wrap">
                  URL :
                  <code className="px-2 py-0.5 rounded bg-ui-bg text-ui-fg break-all">{issuedToken.ingestUrl}</code>
                  <CopyButton value={issuedToken.ingestUrl} />
                </div>
                <div className="text-xs text-ui-fg2 mt-1 flex items-center gap-2 flex-wrap">
                  Header :
                  <code className="px-2 py-0.5 rounded bg-ui-bg text-ui-fg break-all">Authorization: Bearer {issuedToken.token}</code>
                  <CopyButton value={issuedToken.token} label="Copier le token" />
                </div>
                <div className="text-xs mt-2 text-ui-muted">
                  Body JSON <code>{"{ rows: [...] }"}</code> (max 2000 lignes par appel). Le token ne sera plus affiché.
                </div>
                <button onClick={() => setIssuedToken(null)} className="mt-2 text-xs text-ui-fg2 hover:text-ui-fg underline">
                  Fermer
                </button>
              </Card>
            )}

            <div className="flex items-center gap-3">
              <button type="button" onClick={issueToken} disabled={tokenBusy} className={secondaryBtnCls}>
                {tokenBusy ? "Génération…" : data.ingestConfigured ? "Régénérer le token d'ingestion" : "Générer un token d'ingestion"}
              </button>
              {tokenError && <span className="text-xs text-red-400">{tokenError}</span>}
            </div>
          </div>
        )}
      </section>

      <section>
        <h2 className={sectionTitleCls}>Fichiers de données (Google Drive)</h2>
        {!bot ? (
          <p className="text-sm text-ui-muted">Créez le bot pour lui rattacher un dossier Drive.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <Card padded className="!p-4">
              <p className="text-xs text-ui-fg2 leading-relaxed">
                Déposez des fichiers <span className="text-ui-fg">CSV, Excel ou Google Sheets</span> dans le dossier Drive du
                client (Drive de <code className="text-ui-fg">data@impulse-analytics.com</code>) : n8n les récupère sous
                une quinzaine de minutes. Première ligne = en-têtes de colonnes, un seul sujet par fichier ; le nom du fichier
                devient le nom du jeu de données. Un fichier redéposé sous le même nom remplace la version précédente (200 000
                lignes maximum par fichier). Le bot ne lit ces fichiers que si la source « Fichiers de données » est
                cochée ci-dessus. Cette source permet aussi au client d&apos;importer lui-même un CSV ou un Excel depuis le chat
                (bouton trombone) : ses fichiers apparaissent ici aussi.
              </p>
            </Card>

            <Card padded>
              <div className="flex flex-col gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ui-fg2">Dossier Drive du client</span>
                  <input
                    type="text"
                    value={form.driveFolderId}
                    onChange={(e) => {
                      setFolderStatus(null);
                      setForm({ ...form, driveFolderId: e.target.value });
                    }}
                    className={`${inputCls} font-mono text-xs`}
                    placeholder="Lien du dossier ou identifiant Drive"
                  />
                  <span className="text-[11px] text-ui-muted">
                    Collez le lien du dossier (…/drive/folders/ID). Le dossier doit être dans le Drive de
                    data@impulse-analytics.com ou partagé avec cette adresse. Vide = aucun dossier.
                  </span>
                </label>
                <div className="flex items-center gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={saveFolder}
                    disabled={folderBusy || form.driveFolderId.trim() === (bot.driveFolderId ?? "")}
                    className={secondaryBtnCls}
                  >
                    {folderBusy ? "Enregistrement…" : "Enregistrer le dossier"}
                  </button>
                  {bot.driveFolderId && (
                    <a
                      href={`https://drive.google.com/drive/folders/${bot.driveFolderId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-ui-accent-ink hover:text-ui-accent-ink underline"
                    >
                      Ouvrir dans Drive
                    </a>
                  )}
                  {folderStatus && (
                    <span className={`text-xs ${folderStatus.tone === "ok" ? "text-emerald-400" : "text-red-400"}`}>
                      {folderStatus.text}
                    </span>
                  )}
                </div>
              </div>
            </Card>

            <DriveDatasets dashboardId={dashboardId} hasFolder={Boolean(bot.driveFolderId)} refreshKey={datasetsRefresh} />
          </div>
        )}
      </section>
    </div>
  );
}

/** Liste des jeux de données chargés depuis le dossier Drive, avec description éditable et retrait. */
function DriveDatasets({ dashboardId, hasFolder, refreshKey }: { dashboardId: string; hasFolder: boolean; refreshKey: number }) {
  const [datasets, setDatasets] = useState<DatasetSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [rowStatus, setRowStatus] = useState<{ key: string; tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setWarning(null);
    try {
      const res = await fetch(`/api/admin/bots/${dashboardId}/datasets`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || "Impossible de lire l'entrepôt de données");
        setDatasets([]);
        return;
      }
      const list = (json.datasets ?? []) as DatasetSummary[];
      setDatasets(list);
      if (json.warning) setWarning(String(json.warning));
      // Les brouillons de description repartent de la valeur enregistrée.
      setDrafts(Object.fromEntries(list.map((d) => [d.datasetKey, d.description ?? ""])));
    } catch {
      setError("Impossible de joindre l'API");
      setDatasets([]);
    } finally {
      setLoading(false);
    }
  }, [dashboardId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  async function saveDescription(ds: DatasetSummary) {
    setBusyKey(ds.datasetKey);
    setRowStatus(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}/datasets`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ datasetKey: ds.datasetKey, description: drafts[ds.datasetKey] ?? "" }),
    });
    const json = await res.json().catch(() => ({}));
    setBusyKey(null);
    if (!res.ok) {
      setRowStatus({ key: ds.datasetKey, tone: "error", text: json.error || "Enregistrement échoué" });
      return;
    }
    setRowStatus({ key: ds.datasetKey, tone: "ok", text: "Description enregistrée" });
    setDatasets((prev) =>
      prev ? prev.map((d) => (d.datasetKey === ds.datasetKey ? { ...d, description: drafts[ds.datasetKey] ?? "" } : d)) : prev,
    );
  }

  async function remove(ds: DatasetSummary) {
    if (!confirm(`Retirer « ${ds.name} » ? Le fichier reste dans Drive et sera rechargé s'il est modifié.`)) return;
    setBusyKey(ds.datasetKey);
    setRowStatus(null);
    const res = await fetch(`/api/admin/bots/${dashboardId}/datasets`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ datasetKey: ds.datasetKey }),
    });
    const json = await res.json().catch(() => ({}));
    setBusyKey(null);
    if (!res.ok) {
      setRowStatus({ key: ds.datasetKey, tone: "error", text: json.error || "Retrait échoué" });
      return;
    }
    load();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-ui-fg2">
          Fichiers chargés{datasets && datasets.length > 0 ? ` (${datasets.length})` : ""}
        </span>
        <button type="button" onClick={load} disabled={loading} className={`${secondaryBtnCls} !px-3 !py-1 text-xs`}>
          {loading ? "Chargement…" : "Rafraîchir"}
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
      {warning && <p className="text-xs text-amber-300">{warning}</p>}

      {loading && datasets === null ? (
        <p className="text-sm text-ui-muted">Chargement des fichiers…</p>
      ) : !datasets || datasets.length === 0 ? (
        !error && (
          <p className="text-sm text-ui-muted">
            Aucun fichier chargé pour l&apos;instant.{!hasFolder && " Indiquez le dossier Drive ci-dessus."}
          </p>
        )
      ) : (
        datasets.map((ds) => {
          const busy = busyKey === ds.datasetKey;
          const status = rowStatus?.key === ds.datasetKey ? rowStatus : null;
          const dirty = (drafts[ds.datasetKey] ?? "") !== (ds.description ?? "");
          return (
            <Card key={ds.datasetKey} padded className="!p-3 flex flex-col gap-2">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="text-sm text-ui-fg font-medium truncate">{ds.name}</div>
                  <div className="text-[11px] text-ui-muted flex items-center gap-2 flex-wrap">
                    <span>{ds.rowCount.toLocaleString("fr-FR")} lignes</span>
                    <span>·</span>
                    <span>chargé le {formatDate(ds.loadedAt)}</span>
                    {ds.source.fileName && (
                      <>
                        <span>·</span>
                        <span className="truncate" title={ds.source.mimeType ?? undefined}>
                          {ds.source.fileName}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {ds.lastError && <Pill tone="red">Erreur</Pill>}
                  <button type="button" onClick={() => remove(ds)} disabled={busy} className={dangerBtnCls}>
                    Retirer
                  </button>
                </div>
              </div>

              {ds.lastError && <p className="text-xs text-red-400 break-words">{ds.lastError}</p>}

              <div className="text-[11px] text-ui-fg2">
                <span className="text-ui-muted">Colonnes : </span>
                {summarizeColumns(ds.columns)}
              </div>

              <div className="flex flex-col gap-1">
                <textarea
                  value={drafts[ds.datasetKey] ?? ""}
                  onChange={(e) => setDrafts({ ...drafts, [ds.datasetKey]: e.target.value })}
                  rows={2}
                  maxLength={1000}
                  className={`${inputCls} text-xs leading-relaxed`}
                  placeholder="Décrivez ce que contient ce fichier pour le bot : ex. « Ventes par magasin et par semaine, montants HT »"
                />
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => saveDescription(ds)}
                    disabled={busy || !dirty}
                    className={`${secondaryBtnCls} !px-3 !py-1 text-xs`}
                  >
                    {busy ? "Enregistrement…" : "Enregistrer"}
                  </button>
                  {status && (
                    <span className={`text-xs ${status.tone === "ok" ? "text-emerald-400" : "text-red-400"}`}>{status.text}</span>
                  )}
                </div>
              </div>
            </Card>
          );
        })
      )}
    </div>
  );
}

function SourceToggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={`flex items-center gap-3 bg-ui-bg border border-ui-line rounded-lg px-3 py-2 ${
        disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:border-ui-line-strong"
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-ui-accent w-4 h-4"
      />
      <span className="min-w-0">
        <span className="block text-sm text-ui-fg">{label}</span>
        {hint && <span className="block text-[11px] text-ui-muted">{hint}</span>}
      </span>
    </label>
  );
}

type FeedbackRow = { id: string; rating: "up" | "down" | null; message: string; conversationId: string | null; question?: string | null; answerExcerpt?: string | null; createdAt: string; email: string | null; name: string | null };

/** What the clients said about this assistant (box of the chat, POST /api/bot/[botId]/feedback). */
function BotFeedbackSection({ dashboardId }: { dashboardId: string }) {
  const [rows, setRows] = useState<FeedbackRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/admin/bots/${dashboardId}/feedback`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ feedback: FeedbackRow[] }>) : { feedback: [] }))
      .then((j) => { if (alive) setRows(j.feedback); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [dashboardId]);
  const up = rows?.filter((r) => r.rating === "up").length ?? 0;
  const down = rows?.filter((r) => r.rating === "down").length ?? 0;
  return (
    <section>
      <h2 className={sectionTitleCls}>Retours des clients</h2>
      {rows === null ? (
        <p className="text-sm text-ui-muted">Chargement</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ui-muted">Aucun retour pour l&apos;instant. Les clients écrivent depuis l&apos;encart « Votre avis » du chat ou les pouces sous chaque réponse.</p>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-ui-muted font-mono tabular-nums">{rows.length} retour{rows.length > 1 ? "s" : ""} · {up} utile{up > 1 ? "s" : ""} · {down} pas utile{down > 1 ? "s" : ""}</p>
          {rows.map((r) => (
            <Card key={r.id} padded className="!p-3">
              <div className="flex items-center justify-between gap-3 text-xs text-ui-muted">
                <span className="truncate">{r.name ? `${r.name} · ` : ""}{r.email ?? ""}</span>
                <span className="font-mono tabular-nums shrink-0">
                  {r.rating === "up" ? <span className="text-ui-pos">utile</span> : r.rating === "down" ? <span className="text-ui-neg">pas utile</span> : null}
                  {r.rating ? " · " : ""}{new Date(r.createdAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                </span>
              </div>
              <p className="text-sm text-ui-fg mt-1 whitespace-pre-wrap">{r.message}</p>
              {(r.question || r.answerExcerpt) && (
                <div className="mt-2 pl-3 border-l border-ui-line space-y-1 text-xs text-ui-muted">
                  {r.question && <p className="whitespace-pre-wrap"><span className="text-ui-fg2">Question :</span> {r.question}</p>}
                  {r.answerExcerpt && <p className="whitespace-pre-wrap line-clamp-4" title={r.answerExcerpt}><span className="text-ui-fg2">Réponse notée :</span> {r.answerExcerpt}</p>}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

