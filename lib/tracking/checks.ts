/**
 * Tracking monitor — the rules (pure: a reading in, findings out).
 *
 * Severity says what the team does with a finding:
 *   critical → a clean break since yesterday or since the last check (a tag that
 *              stopped firing, a tool that stopped receiving, two tools that
 *              agreed and no longer do). The only level that may reach Slack.
 *   warning  → something is wrong but has been for a while (structural gap, tag
 *              never seen): shown in the application, to be fixed.
 *   info     → context (container republished, banner the robot could not accept).
 *
 * « Previous » is the union of what the robot saw over the last seven nights
 * (lib/tracking/store.ts): a tag that disappears stays a break for a week, then
 * becomes an installed defect. The run re-reads a page before calling such a
 * break (lib/tracking/run.ts), so one slow load is not an alert.
 *
 * A break is only called when a second source agrees or when the volume makes
 * chance implausible: the robot's view of the site and the day series of the
 * tools are read together, so a quiet Sunday or a slow GA4 is not an alert.
 */

import { bareHost } from "@/lib/tracking/site-parse";
import type { AdsSeries, ClientReading, DayValue, Finding, PixelSeries, PreviousState, SiteObservation } from "@/lib/tracking/types";

// ---------------------------------------------------------------- series

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const valueOn = (series: DayValue[] | undefined, date: string): number => series?.find((d) => d.date === date)?.value ?? 0;

/** Sum over `days` days ending on `end` (inclusive). */
export function sumWindow(series: DayValue[] | undefined, end: string, days: number): number {
  let s = 0;
  for (let i = 0; i < days; i++) s += valueOn(series, addDays(end, -i));
  return s;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface Baseline {
  /** What a normal day looks like: the lowest of the 14-day median, the mean of the last 7 days and the same weekday of the three previous weeks. */
  expected: number;
  /** Days with a non-zero value among the 14 before `day`. */
  activeDays: number;
}

/**
 * The lower of two references on purpose: a site that sleeps at the weekend
 * has a low same-weekday mean on Sunday, a site in decline has a low recent
 * median — in both cases the bar to call a break goes down, not up.
 */
export function baseline(series: DayValue[] | undefined, day: string): Baseline {
  const last14: number[] = [];
  for (let i = 1; i <= 14; i++) last14.push(valueOn(series, addDays(day, -i)));
  const sameWeekday = [7, 14, 21].map((i) => valueOn(series, addDays(day, -i)));
  const weekdayMean = sameWeekday.reduce((a, b) => a + b, 0) / sameWeekday.length;
  const recentMean = last14.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
  return { expected: Math.min(median(last14), weekdayMean, recentMean), activeDays: last14.filter((v) => v > 0).length };
}

// ---------------------------------------------------------------- wording

const nf = (n: number): string => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString("fr-FR");
const pct = (ratio: number): string => `${Math.round(ratio * 100)} %`;
const times = (ratio: number): string => `${(Math.round(ratio * 10) / 10).toLocaleString("fr-FR")}×`;
const dayFr = (date: string): string => new Date(`${date}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const list = (xs: string[]): string => xs.join(", ");

// ---------------------------------------------------------------- thresholds

/** Under this share of a normal day, a volume has collapsed. */
const COLLAPSE = 0.3;
/** Daily volume from which a collapse of page views / sessions means something. */
const MIN_TRAFFIC = 50;
/** Daily volume from which a full day at zero is worth a look (P(0) < 1 % at 5 a day), and from which it is a break (P(0) < 0.05 % at 8). */
const MIN_EVENT = 5;
const SURE_EVENT = 8;
const MIN_EVENT_GOOGLE = 3;
/** Meta events whose disappearance costs the campaigns their optimisation signal. */
const META_CONVERSION_EVENTS = new Set(["Purchase", "Lead", "CompleteRegistration", "SubmitApplication", "Subscribe", "StartTrial", "Contact", "Schedule"]);

// ---------------------------------------------------------------- site

const usable = (s: Pick<SiteObservation, "status" | "blocked" | "error">): boolean => s.error === null && !s.blocked && s.status !== null && s.status < 400;
/** After-consent tags can be judged when the banner was accepted, or when there is no banner at all. */
const conclusive = (s: Pick<SiteObservation, "consentClicked"> & { cmp?: string | null }): boolean => s.consentClicked || !s.cmp;

function spendOver(ads: AdsSeries[], platform: "meta" | "google", day: string, days = 7): number {
  return ads.filter((a) => a.platform === platform).reduce((s, a) => s + sumWindow(a.spend, day, days), 0);
}

function siteFindings(reading: ClientReading, previous: PreviousState | null): Finding[] {
  const out: Finding[] = [];
  const hasMetaAds = spendOver(reading.ads, "meta", reading.day) > 0;
  const accountPixels = new Set(reading.pixels.map((p) => p.pixelId));
  const pixelPageViewsYesterday = reading.pixels.reduce((s, p) => s + valueOn(p.events.PageView, reading.day), 0);

  for (const s of reading.sites) {
    const at = `@${bareHost(s.host)}`;
    if (s.error?.startsWith("navigateur")) continue; // the robot failed, not the site
    if (s.error !== null) {
      out.push({ key: `site:down${at}`, kind: "site_down", layer: "site", severity: "warning", title: `${s.host} ne répond pas au robot`, detail: `La page ${s.url} n'a pas pu être chargée (deux essais) : ${s.error}. Les tags de ce site n'ont pas été contrôlés cette nuit.` });
      continue;
    }
    if (s.blocked) {
      out.push({ key: `site:blocked${at}`, kind: "site_blocked", layer: "site", severity: "info", title: `${s.host} bloque le robot`, detail: `Le site répond par une protection anti-robots (code ${s.status ?? "?"}) : les tags du site ne peuvent pas être lus, seuls les chiffres des outils sont contrôlés.` });
      continue;
    }
    if (s.status !== null && s.status >= 400) {
      out.push({ key: `site:http${at}`, kind: "site_http", layer: "site", severity: "warning", title: `${s.host} répond ${s.status}`, detail: `La page ${s.url} renvoie une erreur ${s.status}. Les tags de ce site n'ont pas été contrôlés cette nuit.` });
      continue;
    }
    const prev = previous?.sites.find((p) => bareHost(p.host) === bareHost(s.host) && usable(p)) ?? null;
    const prevConclusive = !!prev && conclusive(prev);
    const ok = conclusive(s);

    // GTM container republished since the last check: context for everything that follows.
    const republished: string[] = [];
    for (const c of s.containers) {
      const before = prev?.containers.find((p) => p.id === c.id);
      if (c.version && before?.version && before.version !== c.version) {
        republished.push(`${c.id} (version ${before.version} → ${c.version})`);
        out.push({ key: `gtm:published@${c.id}`, kind: "gtm_published", layer: "gtm", severity: "info", title: `${c.id} a été republié`, detail: `Le conteneur ${c.id} de ${s.host} est passé de la version ${before.version} à la version ${c.version} depuis le dernier contrôle.` });
      }
    }
    const context = republished.length ? ` Le conteneur ${list(republished)} a été republié depuis le dernier contrôle.` : "";

    // GTM itself.
    if (prev && prev.after.gtm.length) {
      const gone = prev.after.gtm.filter((id) => !s.after.gtm.includes(id));
      if (gone.length && !s.after.gtm.length) {
        out.push({ key: `gtm:missing${at}`, kind: "gtm_missing", layer: "gtm", severity: "critical", title: `GTM ne se charge plus sur ${s.host}`, detail: `Le conteneur ${list(gone)} était chargé ces sept derniers jours et ne l'est plus (page relue deux fois) : tous les tags qu'il porte sont coupés.` });
      } else if (gone.length) {
        out.push({ key: `gtm:replaced${at}`, kind: "gtm_replaced", layer: "gtm", severity: "warning", title: `Conteneur GTM changé sur ${s.host}`, detail: `${list(gone)} n'est plus chargé ; le site charge maintenant ${list(s.after.gtm)}.` });
      }
    } else if (!s.after.gtm.length && !s.after.ga4Loaded.length && !s.after.ga4.length && !s.after.metaPixels.length && ok) {
      out.push({ key: `site:no_tags${at}`, kind: "site_no_tags", layer: "site", severity: "warning", title: `Aucun tag de mesure vu sur ${s.host}`, detail: `Ni GTM, ni GA4, ni pixel Meta ne se déclenchent sur ${s.url}, consentement accepté. Vérifiez l'adresse du site suivie pour ce client.` });
    }

    if (s.cmp && !s.consentClicked) {
      out.push({ key: `site:consent${at}`, kind: "consent_not_accepted", layer: "site", severity: "info", title: `Bandeau ${s.cmp} non accepté par le robot`, detail: `Le robot n'a pas trouvé le bouton d'acceptation du bandeau de ${s.host} : les tags soumis au consentement n'ont pas pu être contrôlés sur le site (les chiffres des outils le sont).` });
    }

    // GA4 on the site.
    if (ok && !s.after.ga4.length) {
      if (prevConclusive && prev!.after.ga4.length) {
        out.push({ key: `ga4:tag_missing${at}`, kind: "ga4_tag_missing", layer: "ga4", severity: "critical", title: `GA4 n'envoie plus rien depuis ${s.host}`, detail: `Ces sept derniers jours le site envoyait vers ${list(prev!.after.ga4)} ; cette nuit, consentement accepté et page relue deux fois, aucun envoi GA4 n'est parti.${context}` });
      } else if (reading.ga4 || s.after.ga4Loaded.length) {
        out.push({ key: `ga4:tag_absent${at}`, kind: "ga4_tag_absent", layer: "ga4", severity: "warning", title: `Aucun envoi GA4 vu sur ${s.host}`, detail: s.after.ga4Loaded.length ? `La librairie GA4 (${list(s.after.ga4Loaded)}) est chargée mais aucun envoi ne part, consentement accepté.` : `Aucun tag GA4 ne se déclenche sur ${s.url}, consentement accepté.` });
      }
    }
    if (s.after.ga4.length && reading.ga4 && reading.ga4.measurementIds.length && reading.sites.length === 1 && (reading.ga4.via === "manual" || reading.ga4.via === "dashboard")) {
      if (!s.after.ga4.some((id) => reading.ga4!.measurementIds.includes(id))) {
        out.push({ key: `ga4:wrong_property${at}`, kind: "ga4_wrong_property", layer: "ga4", severity: "warning", title: `${s.host} n'envoie pas vers la propriété GA4 suivie`, detail: `Le site envoie vers ${list(s.after.ga4)} alors que la propriété rattachée (« ${reading.ga4.propertyName} ») attend ${list(reading.ga4.measurementIds)}.` });
      }
    }
    if (s.consentClicked && s.after.gcs.length && s.after.gcs.every((g) => /^G1?00$/.test(g))) {
      out.push({ key: `ga4:consent_denied${at}`, kind: "consent_mode_stuck", layer: "ga4", severity: "warning", title: `Consentement accepté mais GA4 reste en « refusé » sur ${s.host}`, detail: `Après acceptation du bandeau${s.cmp ? ` ${s.cmp}` : ""}, les envois GA4 portent toujours l'état refusé (gcs=${list(s.after.gcs)}) : le consentement n'est pas transmis à Google, les conversions sont modélisées ou perdues.` });
    }

    // Meta pixel on the site.
    if (ok && !s.after.metaPixels.length) {
      if (prevConclusive && prev!.after.metaPixels.length) {
        out.push({ key: `meta:pixel_missing${at}`, kind: "meta_pixel_missing", layer: "meta", severity: "critical", title: `Le pixel Meta ne se déclenche plus sur ${s.host}`, detail: `Ces sept derniers jours le pixel ${list(prev!.after.metaPixels)} envoyait ses événements ; cette nuit, consentement accepté et page relue deux fois, rien n'est parti.${context}` });
      } else if (hasMetaAds) {
        // The pixel still receives page views: it is fed another way (server side, late loading) — context, not an alarm.
        const fed = pixelPageViewsYesterday >= 20;
        out.push({ key: `meta:pixel_absent${at}`, kind: "meta_pixel_absent", layer: "meta", severity: fed ? "info" : "warning", title: `Aucun pixel Meta vu sur ${s.host}`, detail: fed ? `Le robot n'a vu partir aucun événement du pixel sur ${s.url}, mais le pixel du compte a bien reçu ${nf(pixelPageViewsYesterday)} PageView hier (envoi côté serveur, ou déclenchement tardif).` : `Le compte Meta dépense, mais aucun événement de pixel ne part de ${s.url}, consentement accepté.` });
      }
    }
    if (s.after.metaPixels.length && accountPixels.size && hasMetaAds && !s.after.metaPixels.some((id) => accountPixels.has(id))) {
      out.push({ key: `meta:pixel_mismatch${at}`, kind: "meta_pixel_mismatch", layer: "meta", severity: "warning", title: `Le pixel de ${s.host} n'est pas celui du compte publicitaire`, detail: `Le site déclenche le pixel ${list(s.after.metaPixels)} ; les comptes Meta du client connaissent ${list(Array.from(accountPixels).slice(0, 5))}. Les campagnes n'optimisent peut-être pas sur les événements de ce site.` });
    }

    // Google Ads tag: only a regression is called (many accounts legitimately import their conversions from GA4).
    if (ok && prevConclusive && (prev!.after.googleAds.length || prev!.after.googleAdsHits.length) && !s.after.googleAds.length && !s.after.googleAdsHits.length) {
      out.push({ key: `google:tag_missing${at}`, kind: "google_tag_missing", layer: "google", severity: "warning", title: `Le tag Google Ads ne se charge plus sur ${s.host}`, detail: `Ces sept derniers jours le site chargeait ${list([...prev!.after.googleAds, ...prev!.after.googleAdsHits].slice(0, 4))} ; plus rien cette nuit.${context}` });
    }

    // Tags leaving before any consent (shown as context: a legal matter, not a measurement break).
    if (s.cmp && (s.before.metaPixels.length || s.before.gcs.some((g) => /^G1?11$/.test(g)))) {
      const what = [s.before.metaPixels.length ? "pixel Meta" : "", s.before.gcs.some((g) => /^G1?11$/.test(g)) ? "GA4 (état « accepté »)" : ""].filter(Boolean);
      out.push({ key: `site:before_consent${at}`, kind: "tags_before_consent", layer: "site", severity: "info", title: `Des tags partent avant le consentement sur ${s.host}`, detail: `Avant tout clic sur le bandeau ${s.cmp}, le robot a vu partir : ${list(what)}.` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- tools

function pixelFindings(reading: ClientReading, ga4Collapsed: { ratio: number } | null): Finding[] {
  const out: Finding[] = [];
  const day = reading.day;
  for (const p of reading.pixels) {
    const pv = p.events.PageView;
    const base = baseline(pv, day);
    const y = valueOn(pv, day);
    const collapsed = base.expected >= MIN_TRAFFIC && y <= COLLAPSE * base.expected;
    if (collapsed) {
      if (ga4Collapsed) {
        out.push({ key: "site:traffic_drop", kind: "traffic_drop", layer: "site", severity: "warning", title: "Trafic en chute hier sur le pixel Meta et sur GA4", detail: `${dayFr(day)} : ${nf(y)} PageView reçus par le pixel « ${p.name} » contre ${nf(base.expected)} d'habitude (${pct(y / base.expected)}), et GA4 à ${pct(ga4Collapsed.ratio)} de son niveau. Les deux outils baissent ensemble : baisse réelle du trafic, site en panne, ou conteneur GTM coupé.` });
      } else {
        out.push({ key: `meta:pixel_silent@${p.pixelId}`, kind: "meta_pixel_silent", layer: "meta", severity: "critical", title: `Le pixel Meta « ${p.name} » ne reçoit presque plus rien`, detail: `${dayFr(day)} : ${nf(y)} PageView reçus contre ${nf(base.expected)} un jour normal (${pct(y / base.expected)}).${reading.ga4 ? " GA4, lui, a un trafic normal : le problème est sur le pixel, pas sur le site." : ""}` });
      }
      continue;
    }
    const pageViewsHealthy = base.expected < MIN_TRAFFIC || y >= 0.5 * base.expected;
    if (!pageViewsHealthy) continue;
    for (const [event, series] of Object.entries(p.events)) {
      if (event === "PageView") continue;
      const b = baseline(series, day);
      if (b.expected < MIN_EVENT || b.activeDays < 12 || valueOn(series, day) > 0) continue;
      const conversion = META_CONVERSION_EVENTS.has(event);
      out.push({ key: `meta:event_stopped@${p.pixelId}:${event}`, kind: "meta_event_stopped", layer: "meta", severity: conversion && b.expected >= SURE_EVENT ? "critical" : "warning", title: `Le pixel Meta ne reçoit plus « ${event} »`, detail: `${dayFr(day)} : aucun événement ${event} reçu par le pixel « ${p.name} », contre ${nf(b.expected)} par jour d'habitude, alors que les PageView continuent (${nf(y)}).${conversion ? " Les campagnes optimisées sur cet événement n'ont plus de signal." : ""}` });
    }
  }
  return out;
}

function ga4Collapse(reading: ClientReading): { ratio: number; expected: number; value: number } | null {
  if (!reading.ga4) return null;
  const b = baseline(reading.ga4.sessions, reading.day);
  const y = valueOn(reading.ga4.sessions, reading.day);
  return b.expected >= MIN_TRAFFIC && y <= COLLAPSE * b.expected ? { ratio: y / b.expected, expected: b.expected, value: y } : null;
}

function ga4Findings(reading: ClientReading, pixelsCollapsed: boolean): Finding[] {
  const g = reading.ga4;
  if (!g) return [];
  const out: Finding[] = [];
  const day = reading.day;
  const collapse = ga4Collapse(reading);
  if (collapse) {
    if (pixelsCollapsed) return out; // already said as a traffic drop
    // GA4 can be late on yesterday: a break is only certain when the day before agrees or when the robot saw no hit leave the site.
    const b = baseline(g.sessions, day);
    const dayBeforeToo = valueOn(g.sessions, addDays(day, -1)) <= COLLAPSE * b.expected;
    const sites = reading.sites.filter((s) => usable(s) && conclusive(s));
    const robotSawNoHit = sites.length > 0 && sites.every((s) => !s.after.ga4.some((id) => !g.measurementIds.length || g.measurementIds.includes(id)));
    const confirmed = dayBeforeToo || robotSawNoHit;
    out.push({ key: "ga4:silent", kind: "ga4_silent", layer: "ga4", severity: confirmed ? "critical" : "warning", title: `GA4 « ${g.propertyName} » ne reçoit presque plus rien`, detail: `${dayFr(day)} : ${nf(collapse.value)} sessions contre ${nf(collapse.expected)} un jour normal (${pct(collapse.ratio)}).${robotSawNoHit ? " Le robot n'a vu partir aucun envoi GA4 du site cette nuit." : dayBeforeToo ? " La veille était déjà au même niveau." : " À confirmer au prochain contrôle : GA4 peut avoir du retard sur la journée d'hier."}${reading.pixels.length ? " Le pixel Meta, lui, reçoit un trafic normal." : ""}` });
    return out;
  }
  const sb = baseline(g.sessions, day);
  const sessionsHealthy = valueOn(g.sessions, day) >= 0.5 * sb.expected && valueOn(g.sessions, day) > 0;
  if (!sessionsHealthy) return out;
  let purchaseFlagged = false;
  const tb = baseline(g.transactions, day);
  if (tb.expected >= MIN_EVENT && tb.activeDays >= 12 && valueOn(g.transactions, day) === 0) {
    purchaseFlagged = true;
    out.push({ key: "ga4:purchase_stopped", kind: "ga4_purchase_stopped", layer: "ga4", severity: tb.expected >= SURE_EVENT ? "critical" : "warning", title: "GA4 n'enregistre plus d'achat", detail: `${dayFr(day)} : aucune transaction dans « ${g.propertyName} », contre ${nf(tb.expected)} par jour d'habitude, alors que les sessions sont normales (${nf(valueOn(g.sessions, day))}).` });
  }
  for (const [event, series] of Object.entries(g.keyEvents)) {
    if (purchaseFlagged && event === "purchase") continue;
    const b = baseline(series, day);
    if (b.expected < MIN_EVENT || b.activeDays < 12 || valueOn(series, day) > 0) continue;
    out.push({ key: `ga4:key_event_stopped@${event}`, kind: "ga4_key_event_stopped", layer: "ga4", severity: b.expected >= SURE_EVENT ? "critical" : "warning", title: `GA4 n'enregistre plus l'événement clé « ${event} »`, detail: `${dayFr(day)} : aucun « ${event} » dans « ${g.propertyName} », contre ${nf(b.expected)} par jour d'habitude, alors que les sessions sont normales.` });
  }
  return out;
}

function googleFindings(reading: ClientReading): Finding[] {
  const out: Finding[] = [];
  const day = reading.day;
  for (const a of reading.ads) {
    if (a.platform !== "google" || !a.actions) continue;
    const cb = baseline(a.clicks, day);
    const clicksHealthy = cb.expected >= 20 && valueOn(a.clicks, day) >= 0.5 * cb.expected;
    const spend28 = sumWindow(a.spend, day, 28);
    const totals = Object.values(a.actions).reduce((s, series) => s + sumWindow(series, day, 28), 0);
    if (spend28 >= 300 && totals === 0) {
      out.push({ key: `google:no_conversions@${a.accountId}`, kind: "google_no_conversions", layer: "google", severity: "warning", title: `Google Ads « ${a.name} » : aucune conversion en 28 jours`, detail: `${nf(spend28)} dépensés sur 28 jours sans une seule conversion enregistrée, toutes actions confondues : le suivi des conversions est absent ou cassé sur ce compte.` });
      continue;
    }
    if (!clicksHealthy) continue;
    for (const [action, series] of Object.entries(a.actions)) {
      const b = baseline(series, day);
      // Two full days at zero: Google can be a few hours late on yesterday.
      if (b.expected < MIN_EVENT_GOOGLE || b.activeDays < 10 || valueOn(series, day) > 0 || valueOn(series, addDays(day, -1)) > 0) continue;
      out.push({ key: `google:conversion_stopped@${a.accountId}:${action}`, kind: "google_conversion_stopped", layer: "google", severity: "critical", title: `Google Ads : « ${action} » ne remonte plus`, detail: `Aucune conversion « ${action} » depuis deux jours sur « ${a.name} », contre ${nf(b.expected)} par jour d'habitude, alors que les clics continuent (${nf(valueOn(a.clicks, day))} hier).` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- gaps between tools

interface Gap { now: number; before: number | null }

/** Ratio a/b over the last 7 days, and over the 14 days before when both sides had enough volume. */
function gap(a: DayValue[] | undefined, b: DayValue[] | undefined, day: string, minA: number, minB: number): (Gap & { a: number; b: number }) | null {
  const a7 = sumWindow(a, day, 7), b7 = sumWindow(b, day, 7);
  if (a7 < minA || b7 < minB) return null;
  const a14 = sumWindow(a, addDays(day, -7), 14), b14 = sumWindow(b, addDays(day, -7), 14);
  return { now: a7 / b7, before: a14 >= minA * 2 && b14 >= minB * 2 ? a14 / b14 : null, a: a7, b: b7 };
}

const sumSeries = (all: Array<DayValue[] | undefined>): DayValue[] => {
  const m = new Map<string, number>();
  for (const s of all) for (const d of s ?? []) m.set(d.date, (m.get(d.date) ?? 0) + d.value);
  return Array.from(m, ([date, value]) => ({ date, value }));
};

function gapFindings(reading: ClientReading): Finding[] {
  const g = reading.ga4;
  if (!g) return [];
  const out: Finding[] = [];
  const day = reading.day;

  // The pixels that belong to the same site as the GA4 property: those the robot saw firing next to it, else all when the client has one site.
  const seen = new Set(reading.sites.filter((s) => s.after.ga4.some((id) => g.measurementIds.includes(id))).flatMap((s) => s.after.metaPixels));
  const sitePixels: PixelSeries[] = seen.size ? reading.pixels.filter((p) => seen.has(p.pixelId)) : reading.sites.length <= 1 ? reading.pixels : [];

  // Purchases: both tools count every order of the site, whatever its source.
  if (sitePixels.length) {
    const px = sumSeries(sitePixels.map((p) => p.events.Purchase));
    const r = gap(px, g.transactions, day, 20, 20);
    if (r && (r.now < 0.6 || r.now > 1.5)) {
      const wasAligned = r.before !== null && r.before >= 0.6 && r.before <= 1.5 && (r.now / r.before < 0.65 || r.now / r.before > 1.5);
      const more = r.now > 1;
      out.push({
        key: "ecart:purchases", kind: "gap_purchases", layer: "ecart", severity: wasAligned ? "critical" : "warning",
        title: more ? `Achats : le pixel Meta en compte ${times(r.now)} plus que GA4` : `Achats : le pixel Meta n'en reçoit que ${pct(r.now)} de ceux de GA4`,
        detail: `Sur 7 jours : ${nf(r.a)} Purchase reçus par le pixel, ${nf(r.b)} transactions dans GA4.${r.before !== null ? ` Les 14 jours précédents le rapport était de ${times(r.before)}${wasAligned ? " : l'écart est nouveau" : " : l'écart est installé"}.` : ""} ${more ? "Événement d'achat déclenché deux fois côté Meta, ou achat GA4 incomplet." : "Événement Purchase qui ne part pas sur une partie des commandes (moyen de paiement, page de confirmation)."}`,
      });
    }
  }

  // Google Ads clicks vs the sessions GA4 gives to google / cpc.
  const linked = reading.ads.filter((a) => a.platform === "google" && g.linkedGoogleAds.includes(a.accountId));
  const googleAccounts = linked.length ? linked : reading.ads.filter((a) => a.platform === "google").length === 1 ? reading.ads.filter((a) => a.platform === "google") : [];
  if (googleAccounts.length) {
    const r = gap(g.sessionsGoogleAds, sumSeries(googleAccounts.map((a) => a.clicks)), day, 0, 100);
    if (r && r.now < 0.4) {
      const broke = r.before !== null && r.before >= 0.4 && r.now / r.before < 0.6;
      out.push({
        key: "ecart:google_clicks", kind: "gap_google_clicks", layer: "ecart", severity: broke ? "critical" : "warning",
        title: r.now < 0.05 ? "GA4 ne voit pas le trafic Google Ads" : `GA4 ne retrouve que ${pct(r.now)} des clics Google Ads`,
        detail: `Sur 7 jours : ${nf(r.b)} clics Google Ads, ${nf(r.a)} sessions « google / cpc » dans GA4.${r.before !== null ? ` Les 14 jours précédents : ${pct(r.before)}${broke ? " — la rupture est récente" : ""}.` : ""} Causes habituelles : marquage automatique (gclid) désactivé ou perdu dans une redirection, GA4 absent des pages d'arrivée, consentement refusé en masse.`,
      });
    }
  }

  // Meta link clicks vs the sessions GA4 gives to paid Meta (needs UTMs).
  const metaAccounts = reading.ads.filter((a) => a.platform === "meta");
  if (metaAccounts.length === 1 || (metaAccounts.length > 1 && reading.sites.length <= 1)) {
    const r = gap(g.sessionsMetaPaid, sumSeries(metaAccounts.map((a) => a.clicks)), day, 0, 200);
    if (r && r.now < 0.1) {
      const broke = r.before !== null && r.before >= 0.25 && r.now / r.before < 0.5;
      out.push({
        key: "ecart:meta_clicks", kind: "gap_meta_clicks", layer: "ecart", severity: broke ? "critical" : "warning",
        title: r.now < 0.02 ? "GA4 n'attribue aucune session aux publicités Meta" : `GA4 n'attribue que ${pct(r.now)} des clics Meta à du payant`,
        detail: `Sur 7 jours : ${nf(r.b)} clics sur lien Meta, ${nf(r.a)} sessions Meta payantes dans GA4.${r.before !== null ? ` Les 14 jours précédents : ${pct(r.before)}${broke ? " — la rupture est récente" : ""}.` : ""} Les publicités n'ont sans doute pas de paramètres UTM (ou un support que GA4 ne range pas en payant) : leur trafic part en « social » ou en « direct ».`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- entry

/** Findings that say « a tag that fired no longer does »: the run reads the page again before believing them. */
export const SITE_REGRESSION_KINDS = new Set(["gtm_missing", "gtm_replaced", "ga4_tag_missing", "meta_pixel_missing", "google_tag_missing"]);

/** Every finding of one client for one night. Keys are unique; critical first. */
export function evaluate(reading: ClientReading, previous: PreviousState | null): Finding[] {
  const collapse = ga4Collapse(reading);
  const pixel = pixelFindings(reading, collapse);
  const pixelsCollapsed = pixel.some((f) => f.kind === "traffic_drop");
  const all = [...siteFindings(reading, previous), ...pixel, ...ga4Findings(reading, pixelsCollapsed), ...googleFindings(reading), ...gapFindings(reading)];
  const byKey = new Map<string, Finding>();
  for (const f of all) if (!byKey.has(f.key)) byKey.set(f.key, f);
  const rank = { critical: 0, warning: 1, info: 2 } as const;
  return Array.from(byKey.values()).sort((a, b) => rank[a.severity] - rank[b.severity]);
}
