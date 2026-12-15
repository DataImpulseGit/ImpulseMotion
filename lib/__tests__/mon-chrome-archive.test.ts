import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ARCHIVE, FOLDER, SOURCE_DIR, buildArchive, listFiles } from "../../scripts/build-mon-chrome.mjs";
import { APP_ORIGIN, RELAY_HOST, relayAddressOk, senderIsMo } from "../../extension/config.mjs";
import { PROTOCOL, SITES } from "../../extension/rules.mjs";
import { EXTENSION_IDS } from "../../server/bridge.mjs";
import { EXTENSION_ID, EXTENSION_VERSION, MON_CHROME_PROTOCOL } from "@/lib/mo/my-chrome";

const read = (f: string) => fs.readFileSync(path.join(SOURCE_DIR, f), "utf8");
const manifest = JSON.parse(read("manifest.json"));

describe("Mon Chrome — manifeste", () => {
  it("debugger, l'onglet cliqué, la réponse « tout mon Chrome » ; les seuls sites de la liste, pas de cookies ni d'historique", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(["debugger", "activeTab", "storage"]);
    expect(manifest.host_permissions.length).toBeGreaterThan(5);
    for (const h of manifest.host_permissions) { const m = /^https:\/\/([a-z.]+)\/\*$/.exec(h); expect(m, h).toBeTruthy(); expect(SITES.some((s: { host: string; path?: RegExp }) => s.host === m![1] && !s.path), h).toBe(true); }
    for (const k of ["optional_permissions", "optional_host_permissions", "content_scripts", "web_accessible_resources", "update_url"]) expect(manifest[k], k).toBeUndefined();
  });
  it("ne parle qu'à impulsemotion.ai et au relais, sans code distant", () => {
    expect(manifest.externally_connectable).toEqual({ matches: [`${APP_ORIGIN}/*`] });
    expect(APP_ORIGIN).toBe("https://impulsemotion.ai");
    const csp = manifest.content_security_policy.extension_pages as string;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain(`connect-src wss://${RELAY_HOST};`);
    expect(csp).not.toMatch(/unsafe|\*|https?:/);
    for (const f of listFiles().filter((n: string) => /\.(mjs|html)$/.test(n))) {
      const code = read(f);
      expect(code, f).not.toMatch(/\beval\(|new Function|importScripts|\bimport\(|innerHTML|<script[^>]+src="http/);
      expect(code, f).not.toMatch(/console\.|chrome\.(cookies|history|scripting|storage\.(sync|session|managed))/);
      // One thing is kept: the yes.
      for (const m of code.matchAll(/storage\.local\.\w+\(([^)]*)\)/g)) expect(["{ all: on }", '"all"'], f).toContain(m[1]);
    }
  });
  it("identifiant stable, le même pour le relais et la page", () => {
    const id = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32).replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
    expect(id).toBe(EXTENSION_IDS[0]);
    expect(id).toBe(EXTENSION_ID);
    expect(manifest.version).toBe(EXTENSION_VERSION);
    expect(PROTOCOL).toBe(MON_CHROME_PROTOCOL);
  });
  it("messages : la page principale de Mo seulement, l'adresse du relais seulement", () => {
    const tab = { id: 1 };
    expect(senderIsMo({ origin: APP_ORIGIN, tab, frameId: 0 })).toBe(true);
    for (const s of [{ origin: "https://impulsemotion.ai.exemple.fr", tab, frameId: 0 }, { origin: "http://impulsemotion.ai", tab, frameId: 0 }, { origin: APP_ORIGIN, tab, frameId: 3 }, { origin: APP_ORIGIN, frameId: 0 }, { origin: "null", tab, frameId: 0 }, undefined]) expect(senderIsMo(s)).toBe(false);
    expect(relayAddressOk(`wss://${RELAY_HOST}/browser/bridge`)).toBe(true);
    for (const a of [`ws://${RELAY_HOST}/browser/bridge`, `wss://${RELAY_HOST}/browser/ws`, "wss://exemple.fr/browser/bridge", `wss://${RELAY_HOST}.exemple.fr/browser/bridge`, `wss://a@${RELAY_HOST}/browser/bridge`, `wss://${RELAY_HOST}/browser/bridge?t=1`, ""]) expect(relayAddressOk(a), a).toBe(false);
  });
});

describe("Mon Chrome — archive téléchargée", () => {
  const zip = fs.readFileSync(ARCHIVE);
  it("est exactement le dossier extension/ (sinon : node scripts/build-mon-chrome.mjs)", () => {
    expect(zip.equals(buildArchive())).toBe(true);
    for (const f of listFiles()) { expect(zip.includes(Buffer.from(`${FOLDER}/${f}`)), f).toBe(true); expect(zip.includes(fs.readFileSync(path.join(SOURCE_DIR, f))), f).toBe(true); }
  });
  it("ne contient ni clé privée, ni secret, ni fichier caché", () => {
    expect(listFiles().filter((f: string) => !/^(icons\/\d+\.png|[a-z]+\.(mjs|html|css|json))$/.test(f))).toEqual([]);
    expect(zip.toString("latin1")).not.toMatch(/PRIVATE KEY|RELAY_SHARED_SECRET|sk-[a-z0-9]|\.env/i);
  });
});
