import { describe, expect, it } from "vitest";
import { parseFollowUpQuick, parseNavIntent, parseQuickIntent, fold } from "@/lib/mo/intents";
import { readLibraryView } from "@/lib/mo/library-intents";
import { ageLabel, daysOnline, isLibraryCard, libraryCardSpec, librarySay, librarySections, parseStarted, sectionNote, shownItems, withLibraryView, withReading, type LibraryCard, type LibraryReading } from "@/lib/mo/library";
import type { AdLibraryAd } from "@/lib/creas/ad-library";

const clients = [{ id: "c1", name: "Naturalia" }, { id: "c2", name: "Cours Legendre" }, { id: "c3", name: "Saveurs" }];
const follow = (s: string) => parseFollowUpQuick(s, clients);
const now = Date.parse("2026-12-15T10:00:00Z");

describe("S3.1 — les phrases de la bibliothèque", () => {
  it("plusieurs marques d'un coup, quatre au plus", () => {
    expect(follow("Montre les pubs de Greenweez et La Fourche")).toMatchObject({ kind: "competitor_ads", brands: ["Greenweez", "La Fourche"], client: null });
    expect(follow("montre les pubs de Greenweez, La Fourche, Biocoop et Aroma-Zone")).toMatchObject({ brands: ["Greenweez", "La Fourche", "Biocoop", "Aroma-Zone"] });
    expect((follow("montre les pubs de A1, B2, C3, D4 et E5") as { brands: string[] }).brands).toHaveLength(4);
  });
  it("les concurrents d'un client", () => {
    for (const s of ["les concurrents de Naturalia", "montre les pubs des concurrents de Naturalia", "les pubs des concurrents de Naturalia dans la bibliothèque"]) expect(follow(s)).toMatchObject({ kind: "competitor_ads", brands: [], client: { id: "c1" } });
  });
  it("le client dans la bibliothèque : le mot fait la différence", () => {
    for (const s of ["les pubs de Naturalia dans la bibliothèque", "montre les créas de Naturalia dans la bibliothèque Meta", "la bibliothèque Meta de Naturalia", "Montre-moi les pubs de Naturalia dans la bibliothèque publicitaire Meta", "ouvre la bibliothèque de Naturalia"]) {
      expect(parseQuickIntent(s, clients), s).toBeNull();
      expect(parseNavIntent(s, clients), s).toBeNull();
      expect(follow(s), s).toMatchObject({ kind: "competitor_ads", brands: ["Naturalia"], client: { id: "c1" }, own: true });
    }
  });
  it("« les créas / pubs de <client> » vont toujours à l'entrepôt", () => {
    for (const s of ["les créas de Naturalia", "montre les pubs de Naturalia", "affiche les créas de Cours Legendre cette semaine", "montre les pubs de Naturalia et leurs chiffres"]) {
      expect(parseQuickIntent(s, clients), s).toMatchObject({ kind: "creatives" });
      expect(follow(s), s).toBeNull();
    }
  });
  it("un client et une marque qui n'en est pas un : la bibliothèque, pour les deux", () => {
    const s = "Montre les pubs de Greenweez et Naturalia";
    expect(parseQuickIntent(s, clients)).toBeNull();
    expect(follow(s)).toMatchObject({ brands: ["Greenweez", "Naturalia"] });
  });
  it("les filtres : image, vidéo, ancienneté, pubs passées", () => {
    expect(follow("montre les vidéos de Greenweez")).toMatchObject({ brands: ["Greenweez"], media: "video" });
    expect(follow("montre les pubs de Greenweez en image")).toMatchObject({ brands: ["Greenweez"], media: "image" });
    expect(follow("montre les pubs de Greenweez en ligne depuis plus de 30 jours")).toMatchObject({ brands: ["Greenweez"], minDays: 30 });
    expect(follow("montre les pubs de La Fourche depuis plus de trois mois")).toMatchObject({ brands: ["La Fourche"], minDays: 90 });
    expect(follow("montre les pubs passées de Greenweez")).toMatchObject({ brands: ["Greenweez"], past: true });
    expect(follow("les vidéos de Naturalia dans la bibliothèque")).toMatchObject({ own: true, media: "video", brands: ["Naturalia"] });
    expect(follow("montre les pubs de Greenweez")).not.toHaveProperty("media");
  });
  it("sans verbe : la marque qui n'est pas un client part en direct, le reste non", () => {
    expect(follow("Les pubs de Greenweez")).toMatchObject({ kind: "competitor_ads", brands: ["Greenweez"], client: null });
    expect(follow("les pubs vidéo de Greenweez en ligne depuis plus de 30 jours")).toMatchObject({ brands: ["Greenweez"], media: "video", minDays: 30 });
    for (const s of ["les pubs de Naturalia", "les pubs de Noël", "les pubs de Greenweez sont mieux faites", "les pubs de la semaine", "les pubs de greenweez sont bien"]) expect(follow(s), s).toBeNull();
  });
  it("chercher une marque dans la bibliothèque, pour un client", () => {
    expect(follow("cherche Biocoop dans la bibliothèque")).toMatchObject({ brands: ["Biocoop"], client: null });
    expect(follow("montre les pubs de Greenweez pour Naturalia")).toMatchObject({ brands: ["Greenweez"], client: { id: "c1" } });
  });
  it("les autres bibliothèques et les questions restent au modèle", () => {
    for (const s of ["étudie la bibliothèque de Huel", "pourquoi les pubs de Greenweez marchent", "la bibliothèque de skills", "la bibliothèque"]) expect(follow(s), s).toBeNull();
  });
  it("les filtres dits sur la carte", () => {
    const v = (s: string) => readLibraryView(fold(s));
    expect(v("que les vidéos")).toEqual({ media: "video" });
    expect(v("montre seulement les images")).toEqual({ media: "image" });
    expect(v("celles en ligne depuis plus de 30 jours")).toEqual({ minDays: 30 });
    expect(v("enlève les filtres")).toEqual({ media: "all", minDays: 0 });
    expect(v("montre tout")).toEqual({ more: true });
    for (const s of ["les vidéos de Greenweez", "garde la deuxième", "fais-en des variations", "publie la vidéo de Naturalia"]) expect(v(s), s).toBeNull();
  });
});

describe("variations : la phrase, jamais une génération", () => {
  it("quelle créa, combien, pour qui, quel style", () => {
    expect(follow("fais-en des variations")).toMatchObject({ kind: "more_like_this", n: 2, style: "" });
    expect(follow("décline la deuxième pour Naturalia")).toMatchObject({ kind: "more_like_this", target: { which: "index", index: 1 }, client: { id: "c1" }, style: "" });
    expect(follow("fais-en quatre comme ça")).toMatchObject({ kind: "more_like_this", n: 4 });
    expect(follow("trois variations de la première")).toMatchObject({ n: 3, target: { which: "index", index: 0 }, style: "" });
    expect(follow("décline celle-là")).toMatchObject({ target: { which: "this" } });
    expect(follow("décline la 3 en bleu nuit")).toMatchObject({ target: { which: "index", index: 2 }, style: "en bleu nuit" });
    expect(follow("deux variations de la dernière créa")).toMatchObject({ n: 2, target: { which: "last" }, style: "" });
  });
  it("ni une page à ouvrir, ni les créas de l'entrepôt", () => {
    for (const s of ["lance des variations de la créa", "montre des variations de la deuxième pour Naturalia", "je veux 2 variations des créas de Naturalia"]) {
      expect(parseNavIntent(s, clients), s).toBeNull(); expect(parseQuickIntent(s, clients), s).toBeNull();
      expect(follow(s), s).toMatchObject({ kind: "more_like_this" });
    }
  });
  it("un type de campagne n'est pas une marque", () => {
    for (const s of ["Les pubs de Performance Max", "les pubs de PMax", "Les pubs de Search", "les pubs de YouTube", "Les pubs de Retargeting", "les pubs de Display"]) expect(follow(s), s).toBeNull();
    expect(follow("Les pubs de Greenweez")).toMatchObject({ kind: "competitor_ads", brands: ["Greenweez"] });
  });
  it("un chiffre qui varie n'est pas une créa à décliner", () => {
    for (const s of ["la variation du CPA de Naturalia", "pourquoi les ventes déclinent"]) expect(follow(s), s).toBeNull();
  });
});

const ad = (id: string, startedAt: string | null, extra: Partial<AdLibraryAd> = {}): AdLibraryAd => ({ id, pageId: "", pageName: "Greenweez", bodies: ["Le bio moins cher"], titles: [], snapshotUrl: null, startedAt, platforms: ["Facebook"], euReach: null, imageUrl: "https://scontent.x/a.jpg", ...extra });
const ok = (brand: string, ads: AdLibraryAd[], extra: object = {}): LibraryReading => ({ brand, ok: true, ads, brandAds: ads.length, ...extra });
const card = (spec: ReturnType<typeof libraryCardSpec>) => ({ ...spec, id: "lib1", x: 0, y: 0, w: 660, turn: 0, at: "2026-12-15T10:00:00Z" }) as LibraryCard;

describe("la carte de la bibliothèque", () => {
  it("lit les dates telles que Meta les écrit", () => {
    expect(["5 jan 2026", "1er août 2026", "12 déc. 2026", "Jan 5, 2026", "2026-03-04T00:00:00", "hier", null].map(parseStarted)).toEqual(["2026-01-05", "2026-08-01", "2026-12-12", "2026-01-05", "2026-03-04", null, null]);
    expect(daysOnline("2026-12-05", now)).toBe(10);
  });
  it("les plus longues d'abord, les dates inconnues à la fin, aucun résultat inventé", () => {
    const c = card(libraryCardSpec([ok("Greenweez", [ad("11111", "1 déc 2026"), ad("22222", null), ad("33333", "1 oct 2026")])], { now }));
    expect(c.items.map((i) => i.adId)).toEqual(["adlib:33333", "adlib:11111", "adlib:22222"]);
    expect(c.items[0].metrics).toEqual({ "En ligne": "depuis 75 j", Format: "Image" });
    expect(Object.keys(c.items[2].metrics)).toEqual(["Format"]);
  });
  it("S3.4 — une marque en échec : les autres sont posées, l'échec est nommé", () => {
    const spec = libraryCardSpec([ok("Greenweez", [ad("1", "1 oct 2026")]), { brand: "La Fourche", ok: false, error: "Meta n'a pas répondu." }], { now });
    expect(spec.items).toHaveLength(1);
    const s = librarySections(card(spec), now);
    expect(s[1].brand.error).toBe("Meta n'a pas répondu.");
    expect(librarySay(spec, now)).toBe("Voilà 1 pub de Greenweez, les plus anciennes d'abord. Meta n'a pas répondu pour La Fourche.");
  });
  it("l'âge est dit quand la réponse a plus d'une heure", () => {
    const at = new Date(now - 3 * 3_600_000).toISOString();
    const spec = libraryCardSpec([ok("Greenweez", [ad("1", null)], { age: { at, ageMs: 3 * 3_600_000, refreshing: true } })], { now });
    expect(ageLabel(at, now)).toBe("vu il y a 3 h");
    expect(librarySay(spec, now)).toContain("vu il y a 3 h, je relis en même temps");
    expect(spec.library.brands[0]).toMatchObject({ at, refreshing: true });
  });
  it("les filtres ne relisent rien ; « la deuxième » compte ce qui est à l'écran", () => {
    const c = card(libraryCardSpec([ok("Greenweez", [ad("1", "1 oct 2026"), ad("2", "1 nov 2026", { videoUrl: "https://v" }), ad("3", "10 déc 2026", { videoUrl: "https://v" })])], { now }));
    expect(shownItems(c, now)).toEqual([0, 1, 2]);
    const videos = withLibraryView(c, { media: "video" });
    expect(shownItems(videos, now)).toEqual([1, 2]);
    expect(shownItems(withLibraryView(videos, { minDays: 30 }), now)).toEqual([1]);
    const none = withLibraryView(c, { minDays: 365 });
    expect(sectionNote(librarySections(none as LibraryCard, now)[0], (none as LibraryCard).library)).toBe("Aucune pub avec ces filtres.");
    expect(videos.items).toHaveLength(3);
  });
  it("les premières lignes, puis toutes ; les deux formats restent représentés dans la réserve", () => {
    const many = [...Array.from({ length: 60 }, (_, i) => ad(`1${i}`, "1 jan 2026")), ...Array.from({ length: 5 }, (_, i) => ad(`9${i}`, "1 déc 2026", { videoUrl: "https://v" }))];
    const c = card(libraryCardSpec([ok("Greenweez", many)], { now }));
    expect(c.items).toHaveLength(48);
    expect(c.items.filter((i) => i.video)).toHaveLength(5);
    expect(shownItems(c, now)).toHaveLength(12);
    expect(shownItems(withLibraryView(c, { more: true }), now)).toHaveLength(48);
  });
  it("une marque relue : sa section change, les verdicts et les autres restent ; un échec ne l'efface pas", () => {
    const base = card(libraryCardSpec([ok("Greenweez", [ad("1", "1 oct 2026"), ad("2", "1 nov 2026")]), ok("Biocoop", [ad("7", null)])], { now }));
    base.items[0].verdict = "keep";
    const r = withReading(base, ok("greenweez", [ad("1", "1 oct 2026"), ad("5", "1 sept 2026")]), now);
    expect(r.items.map((i) => [i.adId, i.verdict])).toEqual([["adlib:5", undefined], ["adlib:1", "keep"], ["adlib:7", undefined]]);
    const failed = withReading(base, { brand: "Greenweez", ok: false, error: "x" }, now);
    expect(failed.items).toHaveLength(3);
    expect(isLibraryCard(failed) && failed.library.brands[0].kept).toBe(true);
  });
  it("une marque absente comme annonceur, ou sans pub : dit tel quel", () => {
    const c = card(libraryCardSpec([{ brand: "Huel", ok: true, ads: [ad("1", null)], brandAds: 0 }, ok("Vide", [])], { now }));
    const [a, b] = librarySections(c, now);
    expect(sectionNote(a, c.library)).toBe("Huel n'apparaît pas comme annonceur. Voici des pubs qui en parlent.");
    expect(sectionNote(b, c.library)).toBe("Aucune pub en cours pour Vide en France.");
  });
});
