/**
 * Variations — the pure part: the form a visual becomes when the person says
 * « fais-en des variations » or clicks « Variations », and the words sent to
 * the image engine. It lives on a creatives card (`card.variations`); the
 * visuals made from it are the card's own items, so « garde la première »
 * or « publie-la » work on them like anywhere else.
 *
 * Two promises are kept here and nowhere weakened:
 *   1. Nothing is spent without the click on « Générer » (lib/mo/variations-run.ts
 *      is the only caller of the engine, and only the action route says « clicked »).
 *   2. What belongs to another brand inspires a STRUCTURE. Its picture, its
 *      name, its sentences never go to the engine: the composition is described
 *      in words, cleaned of them (`scrub`), and the whole prompt is checked
 *      once more before it leaves (`promptLeak`).
 *
 * Client-safe: the browser shows the same refusals as the server.
 */

import type { MoCard } from "@/lib/mo/model";

export type AxisKey = "hook" | "mood" | "setting" | "framing";
export interface VariationAxis { key: AxisKey; value: string; on: boolean }
export const AXES: Record<AxisKey, { label: string; hint: string; start: string; ask: string }> = {
  hook: { label: "Accroche", hint: "Ce que dit le titre", start: "Une question directe sur le besoin du client", ask: "Accroche à faire passer dans le titre, réécrite pour la marque" },
  mood: { label: "Ambiance", hint: "Lumière, couleurs, saison", start: "Lumière naturelle du matin, tons chauds", ask: "Ambiance, lumière et couleurs" },
  setting: { label: "Décor", hint: "Où ça se passe", start: "En situation, à la maison", ask: "Décor" },
  framing: { label: "Cadrage", hint: "Plan, angle", start: "Gros plan sur le produit", ask: "Cadrage" },
};
export const AXIS_KEYS = Object.keys(AXES) as AxisKey[];
export const AXES_MIN = 2;
export const AXES_MAX = 4;
export const AXIS_VALUE_MAX = 160;
/** Formats the engine delivers as asked (server/fal.mjs, Nano Banana 2): nothing here is silently turned into another one. */
export const VARIATION_RATIOS = ["4:5", "1:1", "9:16", "16:9"] as const;
export type VariationRatio = (typeof VARIATION_RATIOS)[number];
export const RATIO_LABELS: Record<VariationRatio, string> = { "4:5": "Fil (4:5)", "1:1": "Carré (1:1)", "9:16": "Story (9:16)", "16:9": "Paysage (16:9)" };
/** Visuals kept on one card. */
export const RESULTS_MAX = 12;
/** A batch that has not come back after this delay never will: the route stops before. */
export const BATCH_LOST_MS = 6 * 60_000;

/** Where the variations start from. `competitor` = anything that is not the chosen client's: its rules are the strict ones. */
export interface VariationSource {
  kind: "own" | "generated" | "competitor";
  name: string;
  /** The picture on the card: our record's, or (a library ad) the copy made when the card opened. Shown, never sent. */
  image?: string;
  /** That copy, on the relay (Meta's links expire). Read to describe another brand's visual; never sent to the engine. */
  file?: string;
  adId?: string;
  assetId?: string;
  templateId?: string;
  /** The video's poster is what is worked from. */
  video?: true;
  /** Names that must not leave: the advertiser, the brand searched. */
  names: string[];
  /** Its own sentences, so that none is written again. */
  phrases: string[];
}
/** What was read of another brand's picture: how it is built, never what it says. */
export interface VariationReading { state: "running" | "done" | "failed"; at: string; structure?: string; hook?: string; style?: string }
export interface VariationBrand { known: boolean; colors: string[]; tone?: string; pictures: number; /** Where each picture joined to the request is shown from: the person sees everything that leaves. */ images?: string[] }
export interface VariationsDoc {
  source: VariationSource;
  axes: VariationAxis[];
  ratio: VariationRatio;
  brand?: VariationBrand;
  reading?: VariationReading;
  /** USD an image, from the engine's own list; null = unknown, nothing can start. */
  unitUsd: number | null;
  /** Goes up when a batch starts: the same click sent twice names a batch that is already gone. */
  batch: number;
  run?: { state: "running" | "done" | "failed"; at: string; n: number; made?: number; error?: string };
}
export type VariationsCard = Extract<MoCard, { type: "creatives" }> & { variations: VariationsDoc };
export const isVariationsCard = (card: MoCard | null | undefined): card is VariationsCard => card?.type === "creatives" && !!card.variations;

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

// ── The form ────────────────────────────────────────────────────────────────

/** Four axes, two ticked (or as many as asked, 2 to 4); a style said out loud goes to the ambiance. */
export function startAxes(opts: { n?: number; style?: string; values?: Partial<Record<AxisKey, string>> } = {}): VariationAxis[] {
  const values = opts.values ?? {};
  const given = AXIS_KEYS.filter((k) => clean(values[k], AXIS_VALUE_MAX));
  const n = Math.min(AXES_MAX, Math.max(AXES_MIN, given.length, opts.n ?? AXES_MIN));
  const first: AxisKey[] = [...given, ...(opts.style ? ["mood" as const] : []), ...AXIS_KEYS];
  const on = new Set([...new Set(first)].slice(0, n));
  return AXIS_KEYS.map((key) => ({ key, on: on.has(key), value: clean(values[key], AXIS_VALUE_MAX) || (key === "mood" && opts.style ? clean(opts.style, AXIS_VALUE_MAX).replace(/^./, (c) => c.toUpperCase()) : AXES[key].start) }));
}

export interface VariationsEdit { axes?: Array<{ key: AxisKey; value?: string; on?: boolean }>; ratio?: VariationRatio }
/** Read field by field: nothing the browser or the model sends is taken as is. */
export function cleanEdit(raw: unknown): VariationsEdit {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const axes = (Array.isArray(r.axes) ? r.axes : []).slice(0, AXES_MAX).flatMap((a) => {
    const x = a && typeof a === "object" ? (a as Record<string, unknown>) : {};
    if (!AXIS_KEYS.includes(x.key as AxisKey)) return [];
    return [{ key: x.key as AxisKey, ...(typeof x.value === "string" ? { value: clean(x.value, AXIS_VALUE_MAX) } : {}), ...(typeof x.on === "boolean" ? { on: x.on } : {}) }];
  });
  return { ...(axes.length ? { axes } : {}), ...((VARIATION_RATIOS as readonly unknown[]).includes(r.ratio) ? { ratio: r.ratio as VariationRatio } : {}) };
}
export const onAxes = (doc: Pick<VariationsDoc, "axes">): VariationAxis[] => doc.axes.filter((a) => a.on);
export function applyVariationsEdit(doc: VariationsDoc, edit: VariationsEdit, now = Date.now()): VariationsDoc {
  if (isRunning(doc, now)) return doc;
  const axes = doc.axes.map((a) => { const e = edit.axes?.find((x) => x.key === a.key); return e ? { ...a, ...(e.value !== undefined ? { value: e.value } : {}), ...(e.on !== undefined ? { on: e.on } : {}) } : a; });
  // Never fewer than two, never more than the four there are.
  const n = axes.filter((a) => a.on).length;
  return { ...doc, axes: n < AXES_MIN || n > AXES_MAX ? axes.map((a, i) => ({ ...a, on: doc.axes[i].on })) : axes, ...(edit.ratio ? { ratio: edit.ratio } : {}) };
}

export const isRunning = (doc: Pick<VariationsDoc, "run">, now = Date.now()): boolean => doc.run?.state === "running" && now - Date.parse(doc.run.at) < BATCH_LOST_MS;
/** It left and never came back: whether the engine made (and counted) anything is not known. */
export const isLost = (doc: Pick<VariationsDoc, "run">, now = Date.now()): boolean => doc.run?.state === "running" && !isRunning(doc, now);

/** The price of a batch: this one function for the button, the check of the click and the daily cap. */
export const batchUsd = (unitUsd: number, n: number): number => Math.round(Math.max(0, unitUsd) * Math.max(0, n) * 1000) / 1000;
export const samePrice = (a: number, b: number): boolean => Math.abs(a - b) < 0.0005;
export const fmtUsd = (v: number): string => `${v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} $`;
export function generateLabel(doc: Pick<VariationsDoc, "axes" | "unitUsd">): string {
  const n = onAxes(doc).length;
  return doc.unitUsd === null ? "Prix indisponible" : `Générer ${n} visuels · ${fmtUsd(batchUsd(doc.unitUsd, n))}`;
}

// ── Another brand's words stay with it ──────────────────────────────────────

const RUN = 4;
/** True when `text` writes again a sentence of `phrases`: four words in a row, or a whole short slogan of two or three. */
export function reusesPhrase(text: string, phrases: string[]): boolean {
  const t = ` ${fold(text)} `;
  if (!t.trim()) return false;
  for (const p of phrases) {
    const words = fold(p).split(" ").filter(Boolean);
    if (words.length < 2) continue;
    if (words.length < RUN) { if (words.join("").length >= 10 && t.includes(` ${words.join(" ")} `)) return true; continue; }
    for (let i = 0; i + RUN <= words.length; i++) if (t.includes(` ${words.slice(i, i + RUN).join(" ")} `)) return true;
  }
  return false;
}
/** The first of `names` written in `text`, as a whole word; the client's own name never counts (« Nature & Découvertes » holds « Nature »). */
export function namesIn(text: string, names: string[], clientName = ""): string | null {
  const own = fold(clientName);
  const t = ` ${own ? ` ${fold(text)} `.split(` ${own} `).join(" · ") : fold(text)} `;
  for (const n of names) { const f = fold(n); if (f.length >= 2 && f !== own && t.includes(` ${f} `)) return n; }
  return null;
}
/** What may be said of another brand's ad: quotes removed, then every clause that names it or writes its sentences again. */
export function scrub(text: string | undefined, source: Pick<VariationSource, "names" | "phrases">, clientName = "", max = 600): string {
  const bare = (text ?? "").replace(/[«“"][^»”"]*[»”"]?/g, " ").replace(/(^|[\s(])['‘][^'’]{3,}['’](?=[\s),.;:]|$)/g, "$1").replace(/\(\s*\)/g, " ").replace(/https?:\S+|\b[\w-]+\.(?:fr|com|eu|io|co|net|org|shop|be|ch)\b/gi, " ");
  return bare.split(/(?<=[.;!?])\s+|\n+/).map((s) => s.replace(/\s+/g, " ").replace(/\s+([.,;])/g, "$1").trim())
    .filter((s) => /[a-zà-ÿ]{3}/i.test(s) && !namesIn(s, source.names, clientName) && !reusesPhrase(s, source.phrases)).join(" ").slice(0, max);
}

/** For a visual whose brand nobody knows (no name to look for): the clauses that write a name of their own — a capital past the first word — go too. */
export const withoutProperNames = (text: string): string => text.split(/(?<=[.;!?])\s+/).filter((s) => !/\S\s+[('’]?(?:[ldLD]['’])?[A-ZÀ-Ý][A-Za-zÀ-ÿ0-9]/.test(s)).join(" ");

/** Why an axis cannot be sent as written; null when it can. Same sentence in the card and from the server. */
export function axisProblem(axis: VariationAxis, source: VariationSource, clientName = ""): string | null {
  if (!axis.value.trim()) return "À remplir, ou à décocher.";
  if (source.kind !== "competitor") return null;
  const name = namesIn(axis.value, source.names, clientName);
  if (name) return `Enlève « ${name} » : on s'inspire, on ne reprend pas une autre marque.`;
  return reusesPhrase(axis.value, source.phrases) ? "C'est une phrase de la pub d'origine : écris la tienne." : null;
}

// ── What the engine receives ────────────────────────────────────────────────

export interface PromptInput { doc: VariationsDoc; axis: VariationAxis; clientName: string; brief: string; /** Pictures of the brand joined to the request. */ brandPictures: number }
/** Used when the picture could not be read: an honest, plain layout rather than nothing. */
const PLAIN_STRUCTURE = "un visuel principal bien dégagé, un titre court, un appel à l'action discret";

export function buildVariationPrompt({ doc, axis, clientName, brief, brandPictures }: PromptInput): string {
  const { source, reading } = doc;
  const other = source.kind === "competitor";
  const colors = doc.brand?.colors.length ? `Couleurs de la marque : ${doc.brand.colors.join(", ")}.` : "";
  const safeBrief = (other ? brief.split("\n").map((l) => scrub(l, source, clientName, 900)).filter(Boolean).join("\n") : brief).slice(0, 1100);
  const pictures = brandPictures ? `${other ? (brandPictures > 1 ? `Images 1 à ${brandPictures}` : "Image 1") : brandPictures > 1 ? `Images 2 à ${1 + brandPictures}` : "Image 2"} = éléments de la marque « ${clientName} » (logo, produits, photos) : reprends-les tels quels, sans les déformer.` : `Aucun élément de marque fourni : reste générique, sans logo et sans nom inventé sur le produit.`;
  const lines = other
    ? [
        `Crée UN visuel publicitaire original pour la marque « ${clientName} ».`,
        safeBrief ? `Contexte de la marque, à respecter :\n${safeBrief}` : "",
        colors, pictures,
        `Structure à suivre, décrite en mots : ${reading?.structure || PLAIN_STRUCTURE}`,
        reading?.hook ? `Mécanique visuelle : ${reading.hook}` : "",
        reading?.style ? `Traitement : ${reading.style}` : "",
      ]
    : [
        `Image 1 = un visuel existant de la marque « ${clientName} ». Fais-en UNE variation : même marque, même produit, même niveau de finition.`,
        safeBrief ? `Contexte de la marque, à respecter :\n${safeBrief}` : "",
        colors, brandPictures ? pictures : "",
      ];
  return [
    ...lines,
    `Cette version ne travaille qu'un point. ${AXES[axis.key].ask} : ${axis.value.trim()}. Le reste garde ${other ? "la structure décrite" : "ce que montre l'image 1"}.`,
    `Textes : en français, courts, lisibles, sans faute, écrits pour « ${clientName} ». Aucun prix, aucune remise, aucune promesse qui ne soit pas donnée ici.`,
    "Interdits : logo, nom, emballage, produit, slogan ou phrase d'une autre marque ; personne réelle reconnaissable ; filigrane.",
    `Format ${doc.ratio}, cadrage publicitaire propre, rendu net.`,
  ].filter(Boolean).join("\n").slice(0, 3900);
}

/** Last look before it leaves: what must not be in the request, or null. Nothing is sent when it answers. */
export function promptLeak(request: { prompt: string; pictures: Array<"brand" | "source"> }, source: VariationSource, clientName: string): string | null {
  if (source.kind !== "competitor") return null;
  if (request.pictures.includes("source")) return "l'image d'une autre marque";
  if (namesIn(request.prompt, source.names, clientName)) return "le nom d'une autre marque";
  return reusesPhrase(request.prompt, source.phrases) ? "une phrase de la pub d'origine" : null;
}

// ── The brand, as the HQ brief gives it ─────────────────────────────────────

/** Colours (hex) and tone written in the client's cached HQ brief; both empty when it says nothing. */
export function brandLook(md: string | null | undefined): { colors: string[]; tone?: string } {
  if (!md) return { colors: [] };
  const colors = [...new Set((md.match(/#[0-9a-f]{6}\b/gi) ?? []).map((c) => c.toUpperCase()))].slice(0, 5);
  const line = md.split(/\r?\n/).find((l) => /\b(?:ton|tonalité|tone of voice)\b\s*(?:de (?:la )?(?:marque|voix)|éditorial)?\s*[:=—-]/i.test(l));
  const tone = line?.replace(/^.*?\b(?:ton|tonalité|tone of voice)\b[^:=—-]*[:=—-]\s*/i, "").replace(/[*_`#]/g, "").trim().slice(0, 120);
  return { colors, ...(tone ? { tone } : {}) };
}

/** The card as the model reads it: it can prepare the form, the button stays with the person. */
export function describeVariations(card: VariationsCard): string {
  const d = card.variations;
  const state = isRunning(d) ? "génération en cours" : `attend le clic de la personne sur « ${generateLabel(d)} » (aucun outil ne peut le faire à sa place)`;
  return ` — CARTE VARIATIONS d'après « ${d.source.name} »${d.source.kind === "competitor" ? " (autre marque : on s'inspire de la structure seulement)" : ""} ; axes : ${onAxes(d).map((a) => `${AXES[a.key].label} = ${a.value}`).join(" ; ")} ; format ${d.ratio} ; ${state}${card.items.length ? ` ; visuels faits : ${card.items.map((it) => `${it.name} [asset ${it.assetId}]`).join(" ; ")}` : ""}`;
}
