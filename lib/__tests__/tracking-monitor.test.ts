import { describe, expect, it } from "vitest";
import { addDays, baseline, evaluate } from "@/lib/tracking/checks";
import { composeDigest } from "@/lib/tracking/digest";
import { matchGa4Property } from "@/lib/tracking/ga4-index";
import { parseGtmContainer, parseHits, pickSiteHosts } from "@/lib/tracking/site-parse";
import { isGoogleAdsSource, isMetaPaidSource, pixelEventsByDay } from "@/lib/tracking/sources";
import { EMPTY_TAGS, type AdsSeries, type ClientReading, type DayValue, type Ga4Series, type PixelSeries, type PreviousState, type SiteObservation, type TagSet } from "@/lib/tracking/types";

const DAY = "2026-12-06"; // a Sunday
/** 28 days ending on DAY; `at(back)` gives the value `back` days before DAY. */
const days = (at: (back: number) => number): DayValue[] => Array.from({ length: 28 }, (_, i) => ({ date: addDays(DAY, -(27 - i)), value: at(27 - i) }));
const flat = (v: number, last?: number, dayBefore?: number) => days((back) => (back === 0 && last !== undefined ? last : back === 1 && dayBefore !== undefined ? dayBefore : v));

const tags = (over: Partial<TagSet> = {}): TagSet => ({ ...EMPTY_TAGS(), ...over });
const site = (over: Partial<SiteObservation> = {}): SiteObservation => ({ host: "www.shop.fr", url: "https://www.shop.fr/", finalUrl: "https://www.shop.fr/", status: 200, error: null, blocked: false, ms: 9000, cmp: "Axeptio", consentClicked: true, before: tags(), after: tags({ gtm: ["GTM-AAAA"], ga4: ["G-SHOP1"], metaPixels: ["111"] }), containers: [{ id: "GTM-AAAA", version: "41", refs: [] }], ...over });
const pixel = (events: Record<string, DayValue[]>, over: Partial<PixelSeries> = {}): PixelSeries => ({ pixelId: "111", name: "Shop", accountId: "900", lastFired: `${DAY}T23:00:00Z`, events, ...over });
const ads = (platform: "meta" | "google", over: Partial<AdsSeries> = {}): AdsSeries => ({ platform, accountId: platform === "meta" ? "900" : "500", name: "Shop", spend: flat(100), clicks: flat(200), ...over });
const ga4 = (over: Partial<Ga4Series> = {}): Ga4Series => ({ propertyId: "1", propertyName: "Shop GA4", via: "dashboard", measurementIds: ["G-SHOP1"], linkedGoogleAds: ["500"], sessions: flat(1000), pageViews: flat(4000), transactions: flat(20), keyEvents: { purchase: flat(20) }, sessionsGoogleAds: flat(150), sessionsMetaPaid: flat(120), ...over });
const reading = (over: Partial<ClientReading> = {}): ClientReading => ({ day: DAY, sites: [site()], pixels: [pixel({ PageView: flat(900), Purchase: flat(20) })], ads: [ads("meta"), ads("google", { actions: { Achat: flat(8) } })], ga4: ga4(), errors: [], ...over });
const previous = (over: Partial<SiteObservation> = {}): PreviousState => ({ sites: [site(over)] });
const kinds = (r: ClientReading, p: PreviousState | null = previous()) => evaluate(r, p).map((f) => `${f.severity}:${f.kind}`);

describe("tracking — reading a page", () => {
  it("reads the tags from the requests of a page", () => {
    const t = parseHits([
      { url: "https://www.googletagmanager.com/gtm.js?id=GTM-MVK9THC" },
      { url: "https://www.googletagmanager.com/gtag/js?id=G-JZRVE9HS2D&cx=c" },
      { url: "https://www.googletagmanager.com/gtag/js?id=AW-1041182747&cx=c" },
      { url: "https://region1.google-analytics.com/g/collect?v=2&tid=G-JZRVE9HS2D&gcs=G111&en=page_view" },
      { url: "https://sgtm.shop.fr/g/collect?v=2&tid=G-JZRVE9HS2D&gcs=G111" },
      { url: "https://www.facebook.com/tr/?id=557103537786287&ev=PageView&dl=x" },
      { url: "https://www.facebook.com/tr/", body: "id=557103537786287&ev=ViewContent" },
      { url: "https://googleads.g.doubleclick.net/pagead/viewthroughconversion/1041182747/?random=1" },
      { url: "https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=CABC123&lib=ttq" },
      { url: "https://www.shop.fr/logo.png" },
    ]);
    expect(t.gtm).toEqual(["GTM-MVK9THC"]);
    expect(t.ga4).toEqual(["G-JZRVE9HS2D"]);
    expect(t.ga4Loaded).toEqual(["G-JZRVE9HS2D"]);
    expect(t.gcs).toEqual(["G111"]);
    expect(t.metaPixels).toEqual(["557103537786287"]);
    expect(t.metaEvents).toEqual(["PageView", "ViewContent"]);
    expect(t.googleAds).toEqual(["AW-1041182747"]);
    expect(t.googleAdsHits).toEqual(["AW-1041182747"]);
    expect(t.tiktok).toEqual(["CABC123"]);
  });

  it("reads the published version and the ids of a GTM container", () => {
    const c = parseGtmContainer("GTM-AAAA", `var data = {"resource": {"version":"41","macros":[{"vtp_measurementId":"G-JZRVE9HS2D"}],"tags":[{"vtp_html":"fbq(\\'init\\', \\'557103537786287\\');"},{"vtp_conversionId":"AW-1041182747"}]}}`);
    expect(c.version).toBe("41");
    expect(c.refs).toEqual(["AW-1041182747", "G-JZRVE9HS2D", "pixel:557103537786287"]);
  });

  it("picks the client's sites from where its ads send people, not the form tools", () => {
    expect(pickSiteHosts([{ host: "www.shop.fr", n: 80 }, { host: "shop.fr", n: 10 }, { host: "fb.me", n: 40 }, { host: "forms.typeform.com", n: 30 }, { host: "blog.shop.fr", n: 3 }, { host: "www.shop.de", n: 30 }])).toEqual(["www.shop.fr", "www.shop.de"]);
    expect(pickSiteHosts([{ host: "fb.me", n: 4 }, { host: null, n: 9 }])).toEqual([]);
  });

  it("sums the hourly buckets of a pixel per day and leaves today out", () => {
    const e = pixelEventsByDay({ data: [
      { start_time: "2026-12-05T22:00:00+0000", data: [{ value: "PageView", count: 10 }] },
      { start_time: "2026-12-06T09:00:00+0000", data: [{ value: "PageView", count: 30 }, { value: "Purchase", count: 2 }] },
      { start_time: "2026-12-06T10:00:00+0000", data: [{ value: "PageView", count: 5 }] },
      { start_time: "2026-12-07T01:00:00+0000", data: [{ value: "PageView", count: 99 }] },
    ] }, DAY);
    expect(e.PageView).toEqual([{ date: "2026-12-05", value: 10 }, { date: "2026-12-06", value: 35 }]);
    expect(e.Purchase).toEqual([{ date: "2026-12-06", value: 2 }]);
  });

  it("recognises Google Ads and paid Meta in GA4's source / medium", () => {
    expect(isGoogleAdsSource("google / cpc")).toBe(true);
    expect(isGoogleAdsSource("google / organic")).toBe(false);
    for (const s of ["facebook paid / cpm", "meta / cpc", "ig / paid_social", "facebook / paid", "instagram / social-ads", "fb / ads"]) expect(isMetaPaidSource(s), s).toBe(true);
    for (const s of ["ig / social", "facebook.com / referral", "google / cpc", "brevo / email", "l.instagram.com / referral"]) expect(isMetaPaidSource(s), s).toBe(false);
  });

  it("finds a GA4 property by the tag seen, else by the site when one property only claims it", () => {
    const index = [{ propertyId: "1", propertyName: "Shop", measurementId: "G-SHOP1", host: "shop.fr" }, { propertyId: "2", propertyName: "Shop (old)", measurementId: "G-OLD", host: "shop.fr" }, { propertyId: "3", propertyName: "Other", measurementId: "G-OTHER", host: "other.fr" }];
    expect(matchGa4Property(index, ["G-SHOP1"], ["www.shop.fr"])).toEqual({ id: "1", name: "Shop", via: "tag" });
    expect(matchGa4Property(index, [], ["www.shop.fr"])).toBeNull(); // two properties claim the site: no guess
    expect(matchGa4Property(index, [], ["www.other.fr"])).toEqual({ id: "3", name: "Other", via: "host" });
  });
});

describe("tracking — baselines", () => {
  it("takes the lower of the recent median and the same weekday", () => {
    // 1000 on weekdays, 200 at the weekend: a Sunday is judged against Sundays.
    const s = days((back) => (back % 7 === 0 || back % 7 === 1 ? 200 : 1000));
    expect(baseline(s, DAY).expected).toBe(200);
  });
});

describe("tracking — rules", () => {
  it("says nothing when everything is in place", () => {
    expect(kinds(reading())).toEqual([]);
  });

  it("calls a pixel that stopped receiving while GA4 is normal", () => {
    const r = reading({ pixels: [pixel({ PageView: flat(900, 40), Purchase: flat(20, 0) })] });
    expect(kinds(r)).toEqual(["critical:meta_pixel_silent"]);
  });

  it("calls a traffic drop, not a tracking break, when the pixel and GA4 fall together", () => {
    const r = reading({ pixels: [pixel({ PageView: flat(900, 40) })], ga4: ga4({ sessions: flat(1000, 60) }) });
    expect(kinds(r)).toEqual(["warning:traffic_drop"]);
  });

  it("calls a conversion event that stopped while page views go on", () => {
    const r = reading({ pixels: [pixel({ PageView: flat(900), Purchase: flat(20, 0), AddToCart: flat(60, 0) })], ga4: ga4({ transactions: flat(20), keyEvents: {} }) });
    expect(kinds(r).sort()).toEqual(["critical:meta_event_stopped", "warning:meta_event_stopped"]);
  });

  it("leaves a rare event alone: a day at zero is chance", () => {
    const r = reading({ pixels: [pixel({ PageView: flat(900), Purchase: days((back) => (back === 0 ? 0 : back % 3 === 0 ? 2 : 0)) })], ga4: ga4({ transactions: flat(1), keyEvents: {} }) });
    expect(kinds(r)).toEqual([]);
  });

  it("holds a GA4 collapse as a warning until the day before or the robot agrees", () => {
    expect(kinds(reading({ ga4: ga4({ sessions: flat(1000, 50) }) }))).toEqual(["warning:ga4_silent"]);
    expect(kinds(reading({ ga4: ga4({ sessions: flat(1000, 50, 80) }) }))).toEqual(["critical:ga4_silent"]);
    const noHit = reading({ sites: [site({ after: tags({ gtm: ["GTM-AAAA"], metaPixels: ["111"] }) })], ga4: ga4({ sessions: flat(1000, 50) }) });
    expect(kinds(noHit, null)).toContain("critical:ga4_silent");
  });

  it("calls GA4 purchases that stopped while sessions are normal", () => {
    expect(kinds(reading({ ga4: ga4({ transactions: flat(20, 0), keyEvents: { purchase: flat(20, 0), generate_lead: flat(9, 0) } }), pixels: [] }))).toEqual(["critical:ga4_purchase_stopped", "critical:ga4_key_event_stopped"]);
  });

  it("calls a Google Ads conversion at zero for two days while clicks go on, not for one", () => {
    expect(kinds(reading({ ads: [ads("meta"), ads("google", { actions: { Achat: flat(8, 0) } })] }))).toEqual([]);
    expect(kinds(reading({ ads: [ads("meta"), ads("google", { actions: { Achat: flat(8, 0, 0) } })] }))).toEqual(["critical:google_conversion_stopped"]);
    expect(kinds(reading({ ads: [ads("meta"), ads("google", { clicks: flat(200, 10), actions: { Achat: flat(8, 0, 0) } })] }))).toEqual([]);
  });

  it("calls a Google Ads account that spends without any conversion in 28 days", () => {
    expect(kinds(reading({ ads: [ads("google", { actions: {} })], ga4: null, pixels: [] }))).toEqual(["warning:google_no_conversions"]);
  });

  it("tells a new gap on purchases from one that has always been there", () => {
    const installed = reading({ pixels: [pixel({ PageView: flat(900), Purchase: flat(8) })] });
    expect(kinds(installed)).toEqual(["warning:gap_purchases"]);
    const fresh = reading({ pixels: [pixel({ PageView: flat(900), Purchase: days((back) => (back < 7 ? 45 : 20)) })] });
    expect(kinds(fresh)).toEqual(["critical:gap_purchases"]);
  });

  it("calls GA4 losing the Google Ads traffic, and Meta ads without UTMs", () => {
    expect(kinds(reading({ ga4: ga4({ sessionsGoogleAds: days((back) => (back < 7 ? 10 : 150)) }) }))).toEqual(["critical:gap_google_clicks"]);
    expect(kinds(reading({ ga4: ga4({ sessionsMetaPaid: flat(2) }) }))).toEqual(["warning:gap_meta_clicks"]);
  });

  it("calls tags that fired at the last check and no longer do, with the republished container as context", () => {
    const r = reading({ sites: [site({ after: tags({ gtm: ["GTM-AAAA"] }), containers: [{ id: "GTM-AAAA", version: "42", refs: [] }] })] });
    const f = evaluate(r, previous());
    expect(f.map((x) => `${x.severity}:${x.kind}`)).toEqual(["critical:ga4_tag_missing", "critical:meta_pixel_missing", "info:gtm_published"]);
    expect(f[0].detail).toContain("version 41 → 42");
    expect(kinds(reading({ sites: [site({ after: tags() , containers: [] })] }))).toContain("critical:gtm_missing");
  });

  it("keeps reporting a tag that has never been there, night after night", () => {
    const never = tags({ gtm: ["GTM-AAAA"], metaPixels: ["111"] });
    const r = reading({ sites: [site({ after: never })] });
    expect(kinds(r, null)).toEqual(["warning:ga4_tag_absent"]);
    expect(kinds(r, previous({ after: never }))).toEqual(["warning:ga4_tag_absent"]);
  });

  it("concludes nothing on consent-bound tags when the banner was not accepted, or the site blocked the robot", () => {
    const notAccepted = reading({ sites: [site({ consentClicked: false, after: tags({ gtm: ["GTM-AAAA"] }) })] });
    expect(kinds(notAccepted)).toEqual(["info:consent_not_accepted"]);
    expect(kinds(reading({ sites: [site({ status: 403, blocked: true, after: tags() })] }))).toEqual(["info:site_blocked"]);
    expect(kinds(reading({ sites: [site({ status: null, error: "navigateur : crash", after: tags() })] }))).toEqual([]);
  });

  it("calls a consent that never reaches Google, and a pixel that is not the account's", () => {
    expect(kinds(reading({ sites: [site({ after: tags({ gtm: ["GTM-AAAA"], ga4: ["G-SHOP1"], gcs: ["G100"], metaPixels: ["111"] }) })] }))).toEqual(["warning:consent_mode_stuck"]);
    expect(kinds(reading({ sites: [site({ after: tags({ gtm: ["GTM-AAAA"], ga4: ["G-SHOP1"], metaPixels: ["999"] }) })] }), previous({ after: tags({ gtm: ["GTM-AAAA"], ga4: ["G-SHOP1"], metaPixels: ["999"] }) }))).toEqual(["warning:meta_pixel_mismatch"]);
  });
});

describe("tracking — Slack message", () => {
  const f = (kind: string, severity: "critical" | "warning" = "critical") => ({ key: kind, kind, layer: "meta" as const, severity, title: `Titre ${kind}`, detail: "Détail." });
  it("stays silent without a new break", () => {
    expect(composeDigest([{ name: "A", opened: [f("gap", "warning")] }, { name: "B", opened: [] }], "https://app")).toBeNull();
  });
  it("says one line when the same break opens on many clients at once", () => {
    const text = composeDigest(Array.from({ length: 8 }, (_, i) => ({ name: `Client ${i}`, opened: [f("meta_pixel_silent")] })), "https://app")!;
    expect(text.split("\n")).toHaveLength(3);
    expect(text).toContain("8 clients");
  });
  it("never goes over ten lines", () => {
    const text = composeDigest(Array.from({ length: 5 }, (_, i) => ({ name: `Client ${i}`, opened: [f("a"), f("b"), f("c")] })), "https://app")!;
    expect(text).toContain("… et 5 autres.");
  });
});

describe("missingAccess", () => {
  const site = { error: null, blocked: false, status: 200 } as never;
  const ads = [{ platform: "google", accountId: "1", name: "x", spend: [], clicks: [] }] as never;
  const ga4 = { propertyId: "1" } as never;
  it("follows a client whose site, GA4 and platform are readable", async () => {
    const { missingAccess } = await import("@/lib/tracking/access");
    expect(missingAccess({ sites: [site], ads, ga4, errors: [] }, { siteKnown: true, ga4Identified: true })).toEqual([]);
  });
  it("sets aside a client without a GA4 property, or without a readable platform", async () => {
    const { missingAccess } = await import("@/lib/tracking/access");
    expect(missingAccess({ sites: [site], ads, ga4: null, errors: [] }, { siteKnown: true, ga4Identified: false })).toEqual(["ga4"]);
    expect(missingAccess({ sites: [site], ads: [], ga4, errors: [] }, { siteKnown: true, ga4Identified: true })).toEqual(["platform"]);
    expect(missingAccess({ sites: [], ads, ga4, errors: [] }, { siteKnown: false, ga4Identified: true })).toEqual(["site"]);
  });
  it("does not confuse a failed read or a site down tonight with a missing access", async () => {
    const { missingAccess } = await import("@/lib/tracking/access");
    const down = { error: "timeout", blocked: false, status: null } as never;
    expect(missingAccess({ sites: [down], ads, ga4: null, errors: [] }, { siteKnown: true, ga4Identified: true, previous: { sites: [{}] } as never })).toEqual([]);
    expect(missingAccess({ sites: [down], ads, ga4, errors: [] }, { siteKnown: true, ga4Identified: true })).toEqual(["site_unreadable"]);
    expect(missingAccess({ sites: [site], ads: [], ga4, errors: [{ source: "Google Ads x", message: "503" }] }, { siteKnown: true, ga4Identified: true })).toEqual([]);
  });
});
