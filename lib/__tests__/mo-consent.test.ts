import { describe, expect, it } from "vitest";
import { CONSENT_TTL_MS, consentSince, parseVia, readConsent, type ConsentAct, type MoVia } from "@/lib/mo/consent";

const ok = (content: string, via: MoVia | undefined, act: ConsentAct = "hq_write") => readConsent({ content, ...(via ? { via } : {}) }, act).ok;

describe("readConsent", () => {
  it("refuse un oui vague dit au micro, en dictée comme en conversation", () => {
    for (const t of ["oui", "Ok.", "vas-y", "C'est bon !", "d'accord", "ouais", "oui oui", "ok vas-y", "confirme", "je confirme", "valide"]) {
      for (const via of ["voice", "conversation"] as const) for (const act of ["hq_write", "meta_publish", "factory_generate", "factory_publish"] as const) expect(ok(t, via, act), `${t} / ${via} / ${act}`).toBe(false);
    }
    expect(readConsent({ content: "oui", via: "voice" }, "hq_write")).toEqual({ ok: false, reason: "too_vague" });
  });
  it("accepte le même oui tapé ou cliqué", () => {
    for (const t of ["oui", "ok", "Vas-y", "c'est bon", "oui, merci", "Confirmer"]) { expect(ok(t, "text"), t).toBe(true); expect(ok(t, undefined), t).toBe(true); expect(ok(t, "click"), t).toBe(true); }
  });
  it("accepte une phrase dite qui nomme l'acte", () => {
    for (const t of ["Mo, confirme", "Mo, je confirme.", "confirme Mo"]) for (const act of ["hq_write", "meta_publish", "factory_generate", "factory_publish"] as const) expect(ok(t, "conversation", act), `${t}/${act}`).toBe(true);
    for (const t of ["enregistre-le dans HQ", "oui, enregistre ça dans HQ", "ajoute-le dans le journal de Naturalia", "confirme l'écriture", "Mo, note-le dans h q"]) expect(ok(t, "voice"), t).toBe(true);
    expect(ok("confirme la publication", "voice", "meta_publish")).toBe(true);
    expect(ok("confirme la génération", "voice", "factory_generate")).toBe(true);
    expect(ok("publie les gardées", "voice", "factory_publish")).toBe(true);
  });
  it("comprend « au journal », « à la fiche » et plusieurs mots d'accord en tête de phrase", () => {
    for (const t of ["ajoute-le au journal", "ajoute-le au journal de Naturalia", "note ça à la fiche", "mets-le à la fiche du client", "oui, vas-y enregistre-le dans HQ", "Mo, c'est bon, confirme", "ok Mo, d'accord, je confirme", "c'est bon, oui, confirme l'enregistrement"]) expect(ok(t, "conversation"), t).toBe(true);
    // Still not an agreement: no act named and Mo not called, an act taken back, another request behind.
    for (const t of ["c'est bon, confirme", "oui vas-y", "Mo, c'est bon", "oui, vas-y, ne l'ajoute pas au journal", "au journal", "ajoute-le au journal et montre les créas", "regarde au journal"]) expect(ok(t, "conversation"), t).toBe(false);
    expect(ok("oui, vas-y enregistre-le dans HQ", "conversation", "meta_publish")).toBe(false);
  });
  it("un acte n'en vaut pas un autre", () => {
    expect(ok("confirme la publication", "voice", "hq_write")).toBe(false);
    expect(ok("enregistre-le dans HQ", "voice", "meta_publish")).toBe(false);
  });
  it("refuse une réserve, une négation, une autre demande", () => {
    for (const t of ["oui mais change le titre", "ne confirme pas", "Mo, ne confirme pas", "non", "oui, attends", "oui et montre-moi les créas de LPEV", "montre les créas", "ok et le CPA ?", ""]) { expect(ok(t, "text"), t).toBe(false); expect(ok(t, "conversation"), t).toBe(false); }
  });
  it("lit via avec prudence", () => { expect(parseVia("click")).toBe("click"); expect(parseVia("CLICK")).toBeUndefined(); expect(parseVia(1)).toBeUndefined(); });
});

describe("consentSince", () => {
  const T = Date.parse("2026-12-15T10:00:00Z");
  const at = (s: number) => new Date(T + s * 1000).toISOString();
  const u = (content: string, s: number, via: MoVia = "text") => ({ role: "user", content, at: at(s), via });
  it("veut une réponse venue APRÈS la préparation, et une seule", () => {
    expect(consentSince([u("enregistre ça dans HQ", -5)], "hq_write", at(0), T + 1000)).toEqual({ ok: false, reason: "not_yet" });
    expect(consentSince([u("enregistre ça dans HQ", -5), { role: "assistant", content: "oui", at: at(2) }], "hq_write", at(0), T + 5000)).toEqual({ ok: false, reason: "not_yet" });
    expect(consentSince([u("oui", 10)], "hq_write", at(0), T + 11_000)).toEqual({ ok: true });
    expect(consentSince([u("montre les créas", 10), u("oui", 20)], "hq_write", at(0), T + 21_000)).toEqual({ ok: false, reason: "other_turn" });
  });
  it("expire après 30 minutes, et une date illisible ne vaut rien", () => {
    expect(consentSince([u("oui", 10)], "hq_write", at(0), T + CONSENT_TTL_MS + 1)).toEqual({ ok: false, reason: "expired" });
    expect(consentSince([u("oui", 10)], "hq_write", "", T)).toEqual({ ok: false, reason: "expired" });
  });
});
