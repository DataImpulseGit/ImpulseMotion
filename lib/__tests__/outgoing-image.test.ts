import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAllowedImage, isAdCdnUrl, isPublicIp, mayFetch } from "@/lib/outgoing-image";
import { fetchImageBytes } from "@/lib/creas/media";

const png = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
const asked: string[] = [];
const web = (pages: Record<string, () => Response>) => vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { asked.push(url); expect(init.redirect).toBe("manual"); return (pages[url] ?? png)(); }));
const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });
afterEach(() => { vi.unstubAllGlobals(); asked.length = 0; });

const CDN = "https://scontent-cdg4-1.xx.fbcdn.net/v/t45/a.jpg?oh=1";

describe("images lues par le serveur", () => {
  it("par défaut : seulement les hôtes des plateformes publicitaires", async () => {
    web({});
    for (const u of [CDN, "https://p16.tiktokcdn.com/x.webp", "https://tpc.googlesyndication.com/simgad/1"]) expect(isAdCdnUrl(u), u).toBe(true);
    for (const u of ["https://exemple.fr/a.png?d=chiffre-affaires-12000", "http://scontent.fbcdn.net/a.jpg", "https://fbcdn.net.evil.fr/a.jpg", "https://evilfbcdn.net/a.jpg", "https://x@scontent.fbcdn.net/a.jpg", "https://scontent.fbcdn.net:8443/a.jpg", "data:image/png;base64,AA", ""]) { expect(isAdCdnUrl(u), u).toBe(false); expect(await fetchImageBytes(u), u).toBeNull(); }
    expect(asked).toEqual([]);
    expect(await fetchImageBytes(CDN)).toMatchObject({ mediaType: "image/png" });
  });
  it("chaque redirection est revérifiée", async () => {
    web({ [CDN]: to("https://169.254.169.254/latest/meta-data"), "https://l.facebook.com/l.php?u=x": to("https://exemple.fr/vol?d=1"), "https://lookaside.facebook.com/a": to(CDN + "&2") });
    expect(await fetchImageBytes(CDN)).toBeNull();
    expect(await fetchImageBytes("https://l.facebook.com/l.php?u=x")).toBeNull();
    expect(await fetchImageBytes("https://lookaside.facebook.com/a")).not.toBeNull();
    expect(asked).toEqual([CDN, "https://l.facebook.com/l.php?u=x", "https://lookaside.facebook.com/a", CDN + "&2"]);
    web({ [CDN]: to(CDN) });
    expect((await fetchAllowedImage(CDN)).status).toBe(508);
  });
  it("adresse donnée par une personne : tout site public, jamais un réseau privé", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) expect(isPublicIp(ip), ip).toBe(false);
    expect(isPublicIp("151.101.1.69")).toBe(true);
    const resolve = async (h: string) => ({ "exemple.fr": ["151.101.1.69"], "piege.fr": ["151.101.1.69", "10.0.0.5"], "muet.fr": [] }[h] ?? []);
    const ok = (u: string) => mayFetch(u, { any: true, resolve });
    expect(await ok("https://exemple.fr/a.png")).toBe(true);
    for (const u of ["https://piege.fr/a.png", "https://muet.fr/a.png", "https://127.0.0.1/a", "https://2130706433/a", "https://0x7f.1/a", "https://[::1]/a", "https://localhost/a", "https://relay.internal/a", "http://exemple.fr/a.png"]) expect(await ok(u), u).toBe(false);
    expect(await mayFetch("https://media.impulse.fr/api/studio/x", { own: "https://media.impulse.fr" })).toBe(true);
  });
});
