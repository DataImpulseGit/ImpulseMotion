import { describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain module of the relay
import { createLibraryCache, createReadQueue, libraryKey, shapeLibraryAnswer, FRESH_MS, STALE_MS, RETRY_MS } from "../../server/adlib-cache.mjs";

const ads = (...names: string[]) => ({ ads: names.map((n, i) => ({ id: `${n}${i}`, pageName: n })), total: names.length, ms: 1 });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function setup(opts: Record<string, unknown> = {}) {
  const clock = { t: 1_000_000_000 };
  const onError = vi.fn();
  return { clock, onError, cache: createLibraryCache({ now: () => clock.t, onError, ...opts }) };
}
const deferred = <T,>() => { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

describe("bibliothèque Meta : la mémoire du relais (sans Chromium)", () => {
  it("fraîche pendant 1 h : aucune lecture, l'âge est donné", async () => {
    const { cache, clock } = setup();
    const read = vi.fn(async () => ads("Greenweez"));
    expect(await cache.get("k", read)).toMatchObject({ cached: false, ageMs: 0 });
    clock.t += FRESH_MS - 1;
    const r = await cache.get("k", read);
    expect(r).toMatchObject({ cached: true, stale: false, refreshing: false, ageMs: FRESH_MS - 1 });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("de 1 h à 24 h : servie tout de suite, relue derrière", async () => {
    const { cache, clock } = setup();
    await cache.get("k", async () => ads("A"));
    clock.t += 3 * 3_600_000;
    const d = deferred<unknown>();
    const read = vi.fn(() => d.promise);
    const r = await cache.get("k", read); // answers though the reading is not finished
    expect(r).toMatchObject({ cached: true, stale: true, refreshing: true, ageMs: 3 * 3_600_000 });
    expect(r.value.ads[0].pageName).toBe("A");
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    d.resolve(ads("B")); await flush();
    expect(await cache.get("k", read)).toMatchObject({ stale: false, ageMs: 0, value: { ads: [{ pageName: "B" }] } });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("au-delà de 24 h : oubliée, relue devant", async () => {
    const { cache, clock } = setup();
    await cache.get("k", async () => ads("A"));
    clock.t += STALE_MS;
    expect(await cache.get("k", async () => ads("B"))).toMatchObject({ cached: false, value: { ads: [{ pageName: "B" }] } });
  });
  it("deux recherches identiques en même temps : une seule lecture", async () => {
    const { cache } = setup();
    const d = deferred<unknown>();
    const read = vi.fn(() => d.promise);
    const both = Promise.all([cache.get("k", read), cache.get("k", read)]);
    await flush(); d.resolve(ads("A"));
    const [a, b] = await both;
    expect(read).toHaveBeenCalledTimes(1);
    expect(a.value).toBe(b.value);
  });
  it("une lecture à la fois, la personne qui attend passe avant les relectures de fond", async () => {
    const queue = createReadQueue();
    const order: string[] = [];
    const first = deferred<void>();
    let active = 0, most = 0;
    const job = (name: string, wait?: Promise<void>) => async () => { active++; most = Math.max(most, active); await wait; order.push(name); active--; };
    const a = queue.push(job("en cours", first.promise));
    const b = queue.push(job("fond 1"), { background: true });
    const c = queue.push(job("fond 2"), { background: true });
    const d = queue.push(job("devant"));
    c.hurry();
    first.resolve();
    await Promise.all([a.promise, b.promise, c.promise, d.promise]);
    expect(order).toEqual(["en cours", "devant", "fond 2", "fond 1"]);
    expect(most).toBe(1);
  });
  it("trop de recherches en attente : refusé, pas empilé", async () => {
    const queue = createReadQueue({ maxWaiting: 1 });
    const d = deferred<void>();
    const a = queue.push(() => d.promise); const b = queue.push(async () => undefined);
    await expect(queue.push(async () => undefined).promise).rejects.toThrow(/en attente/);
    d.resolve(); await Promise.all([a.promise, b.promise]);
  });
  it("un échec ou une réponse vide n'efface pas la bonne, et laisse Meta tranquille un moment", async () => {
    for (const bad of [async () => ads(), async () => { throw new Error("bloqué"); }]) {
      const { cache, clock } = setup();
      await cache.get("k", async () => ads("A"));
      clock.t += 2 * 3_600_000;
      const read = vi.fn(bad as () => Promise<unknown>);
      await cache.get("k", read); await flush();
      const again = await cache.get("k", read);
      expect(again.value.ads[0].pageName).toBe("A");
      expect(again).toMatchObject({ ageMs: 2 * 3_600_000, refreshing: false });
      expect(read).toHaveBeenCalledTimes(1);
      clock.t += RETRY_MS;
      expect((await cache.get("k", read)).refreshing).toBe(true);
      await flush();
    }
  });
  it("« Relancer » relit même quand c'est frais ; s'il échoue, la bonne réponse revient avec la mention", async () => {
    const { cache } = setup();
    await cache.get("k", async () => ads("A"));
    expect(await cache.get("k", async () => ads("B"), { force: true })).toMatchObject({ cached: false, value: { ads: [{ pageName: "B" }] } });
    expect(await cache.get("k", async () => { throw new Error("x"); }, { force: true })).toMatchObject({ failed: true, value: { ads: [{ pageName: "B" }] } });
    expect(await cache.get("k", async () => ads(), { force: true })).toMatchObject({ failed: true, value: { ads: [{ pageName: "B" }] } });
  });
  it("sans bonne réponse en mémoire, l'échec remonte et n'est pas gardé", async () => {
    const { cache } = setup();
    await expect(cache.get("k", async () => { throw new Error("bloqué"); })).rejects.toThrow("bloqué");
    expect(await cache.get("k", async () => ads("A"))).toMatchObject({ cached: false });
  });
  it("taille bornée : la moins demandée part la première", async () => {
    const { cache, clock } = setup({ maxEntries: 2 });
    await cache.get("a", async () => ads("A")); clock.t++;
    await cache.get("b", async () => ads("B")); clock.t++;
    await cache.get("a", async () => ads("X"));
    await cache.get("c", async () => ads("C"));
    expect(cache.size()).toBe(2);
    expect([cache.has("a"), cache.has("b"), cache.has("c")]).toEqual([true, false, true]);
  });
});

describe("bibliothèque Meta : une seule clé par recherche réelle", () => {
  it("accents et casse ignorés ; pays et pubs passées séparés", () => {
    expect(libraryKey({ q: "La Fourche", country: "FR", active: true })).toBe(libraryKey({ q: " la fourché ", country: "FR", active: true }));
    expect(libraryKey({ q: "x", country: "FR", active: true })).not.toBe(libraryKey({ q: "x", country: "BE", active: true }));
    expect(libraryKey({ q: "x", country: "FR", active: true })).not.toBe(libraryKey({ q: "x", country: "FR", active: false }));
  });
  it("le filtre de marque et le nombre s'appliquent après la lecture", () => {
    const raw = ads("Autre", "Greenweez", "Greenweez");
    expect(shapeLibraryAnswer(raw, { q: "greenweez", limit: 24, brandOnly: true })).toMatchObject({ brandAds: 2, brandOnly: true, ads: [{ pageName: "Greenweez" }, { pageName: "Greenweez" }] });
    expect(shapeLibraryAnswer(raw, { q: "greenweez", limit: 24, brandOnly: false }).ads).toHaveLength(3);
    expect(shapeLibraryAnswer(raw, { q: "inconnu", limit: 2, brandOnly: true })).toMatchObject({ brandAds: 0, brandOnly: false, total: 3 });
  });
});
