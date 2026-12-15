import { describe, expect, it, vi } from "vitest";
import { CUT, Downsampler, SPEECH_RATE, UtteranceCutter, encodeWav, levelOf, type CutEvent } from "@/lib/mo/audio";
import { CONVERSATION_OFF, Conversation, HANG_MS, IDLE_CLOSE_MS, REOPEN_MS, conversationSign, dropPhrase, endsHanging, enqueuePhrase, isCorrection, isEcho, isMumble, leftBehind, parseVoiceOrder, pickChip, type ConversationPorts, type ConversationState, type QueuedPhrase } from "@/lib/mo/conversation";

const FRAME = 320; // 20 ms
/** A block of a constant level (0..1 on the meter). */
const block = (level: number) => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? 1 : -1) * (level / 6));
const ms = (n: number) => Math.round(n / 20);

describe("Découpage du micro ouvert", () => {
  const feed = (c: UtteranceCutter, level: number, forMs: number, mo = false) => { const ev: CutEvent[] = []; for (let i = 0; i < ms(forMs); i++) ev.push(...c.push(block(level), mo).events); return ev; };
  const utt = (ev: CutEvent[]) => ev.flatMap((e) => (e.type === "utterance" ? [e.utterance] : []));

  it("garde au moins 400 ms avant la voix, dans un WAV complet", () => {
    const c = new UtteranceCutter();
    feed(c, 0.01, 1000);
    const [u] = utt([...feed(c, 0.5, 900), ...feed(c, 0.01, 800)]);
    expect(u.preRollMs).toBeGreaterThanOrEqual(400);
    // The quiet part really is in the file, then the voice.
    const quiet = u.pcm.subarray(0, (400 / 1000) * SPEECH_RATE);
    expect(levelOf(quiet)).toBeLessThan(0.05);
    expect(levelOf(u.pcm.subarray((u.preRollMs / 1000) * SPEECH_RATE, (u.preRollMs / 1000) * SPEECH_RATE + 3200))).toBeGreaterThan(0.4);
    const wav = new DataView(encodeWav(u.pcm));
    const tag = (at: number) => String.fromCharCode(wav.getUint8(at), wav.getUint8(at + 1), wav.getUint8(at + 2), wav.getUint8(at + 3));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(wav.getUint32(24, true)).toBe(16000);
    expect(wav.getUint32(40, true)).toBe(u.pcm.length * 2);
    expect(wav.byteLength).toBe(44 + u.pcm.length * 2);
  });
  it("une phrase finit après 600 à 700 ms de silence, une pause plus courte ne la coupe pas", () => {
    expect(CUT.silenceMs).toBeGreaterThanOrEqual(600); expect(CUT.silenceMs).toBeLessThanOrEqual(700);
    const c = new UtteranceCutter();
    feed(c, 0.01, 600);
    expect(utt([...feed(c, 0.5, 400), ...feed(c, 0.01, 400), ...feed(c, 0.5, 400)])).toHaveLength(0);
    expect(utt(feed(c, 0.01, 700))).toHaveLength(1);
  });
  it("un choc bref n'est pas une phrase", () => {
    const c = new UtteranceCutter();
    feed(c, 0.01, 600);
    const ev = [...feed(c, 0.6, 100), ...feed(c, 0.01, 800)];
    expect(ev.map((e) => e.type)).toEqual(["start", "cancel"]);
  });
  it("le seuil suit le bruit de la pièce ; un bruit fort qui dure est signalé", () => {
    const c = new UtteranceCutter();
    feed(c, 0.09, 3000);
    expect(c.threshold).toBeCloseTo(0.225, 2);
    expect(utt([...feed(c, 0.2, 1000), ...feed(c, 0.09, 800)])).toHaveLength(0);
    expect(c.noisy).toBe(false);
    const loud = new UtteranceCutter();
    feed(loud, 0.4, 9000);
    expect(loud.noisy).toBe(true);
    expect(loud.inSpeech).toBe(false); // the fan does not stay « a sentence » for ever
  });
  it("Mo parle : sa voix faible ne compte pas ; 400 ms de vraie voix le coupent et la phrase reste entière", () => {
    const c = new UtteranceCutter();
    feed(c, 0.01, 600, true);
    expect(feed(c, 0.2, 1000, true)).toEqual([]);
    const ev = feed(c, 0.6, 380, true);
    expect(ev.map((e) => e.type)).toEqual(["start"]);
    const then = feed(c, 0.6, 100, true);
    expect(then.map((e) => e.type)).toEqual(["barge"]);
    const [u] = utt([...feed(c, 0.6, 500), ...feed(c, 0.01, 700)]);
    expect(u.underMo).toBe(false);
    expect(u.pcm.length / SPEECH_RATE).toBeGreaterThan(1.3);
  });
  it("un long discours part en morceaux sous la limite du serveur, sans trou ni doublon", () => {
    const c = new UtteranceCutter();
    feed(c, 0.01, 600);
    let total = 0;
    const parts = utt(Array.from({ length: 3000 }, (_, i) => c.push(block(i % 50 < 10 ? 0.01 : 0.5), false).events).flat().concat(feed(c, 0.01, 700)));
    for (const p of parts) { total += p.pcm.length; expect(p.pcm.length / SPEECH_RATE).toBeLessThan(55); }
    expect(parts).toHaveLength(2);
    expect(parts[0].forced).toBe(true);
    expect(total / SPEECH_RATE).toBeGreaterThan(60); expect(total / SPEECH_RATE).toBeLessThan(62);
  });
  it("maintenir et relâcher envoie tout de suite, sans attendre un silence", () => {
    const c = new UtteranceCutter();
    feed(c, 0.01, 600);
    c.hold(); feed(c, 0.05, 900);
    const [u] = utt(c.release());
    expect(u.held).toBe(true); expect(u.preRollMs).toBeGreaterThanOrEqual(400);
    c.hold(); feed(c, 0.5, 60);
    expect(c.release().map((e) => e.type)).toEqual(["cancel"]);
  });
  it("48 kHz et 44,1 kHz deviennent 16 kHz, bloc après bloc", () => {
    for (const rate of [48_000, 44_100, 16_000, 8_000]) {
      const d = new Downsampler(rate);
      let n = 0; let first = NaN;
      for (let i = 0; i < 100; i++) { const out = d.push(new Float32Array(1024).fill(0.25)); n += out.length; if (Number.isNaN(first)) first = out[0]; }
      expect(Math.abs(n - (102_400 * 16_000) / rate)).toBeLessThan(2);
      expect(first).toBeCloseTo(0.25, 5);
    }
  });
});

/** The microphone, the transcription and the clock of a conversation, played by hand. */
function stage(opts: { deny?: string } = {}) {
  const got: string[] = []; const silenced: boolean[] = []; const states: ConversationState[] = []; const answers: Array<string | Error> = [];
  const mics: Array<{ stop: ReturnType<typeof vi.fn>; live: boolean; frame: (p: Float32Array) => void; lost: () => void }> = [];
  let clock = 0; let speaking = false; let late: Array<() => void> | null = null;
  const barge = vi.fn(() => { speaking = false; });
  const transcribe = vi.fn(async (wav: ArrayBuffer) => { void wav; const a = answers.shift() ?? ""; if (a instanceof Error) throw a; return a; });
  const openMic = vi.fn(async (cb: Parameters<ConversationPorts["openMic"]>[0]) => {
    if (opts.deny) throw new Error(opts.deny);
    if (late) await new Promise<void>((r) => late!.push(r));
    const mic = { live: true, stop: vi.fn(() => { mic.live = false; }), frame: cb.onFrame, lost: cb.onLost };
    mics.push(mic);
    return mic;
  });
  const conv = new Conversation({ openMic, transcribe, onText: (t, silencedMo) => { got.push(t); silenced.push(silencedMo); }, onState: (s) => states.push(s), onLevel: () => undefined, onSpeechStart: () => undefined, onBargeIn: barge, isMoSpeaking: () => speaking, moSaid: () => "Le coût par achat monte de douze pour cent", now: () => clock });
  const sound = async (level: number, forMs: number) => { for (let i = 0; i < ms(forMs); i++) { clock += 20; const m = mics.at(-1); if (m?.live) m.frame(block(level)); } await settle(); };
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const say = async (text: string | Error, voice = 600) => { answers.push(text); await sound(0.5, voice); await sound(0.01, 700); };
  return { conv, got, silenced, states, mics, openMic, transcribe, barge, sound, say, settle, wait: (n: number) => { clock += n; }, moSpeaks: (v: boolean) => { speaking = v; }, openLate: () => { late = []; return () => late!.forEach((r) => r()); } };
}

describe("Conversation avec Mo", () => {
  it("dix phrases à la suite : un seul micro ouvert, dix textes dans l'ordre", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    const phrases = Array.from({ length: 10 }, (_, i) => `montre la créa ${i + 1} de Naturalia`);
    for (const p of phrases) await s.say(p);
    expect(s.got).toEqual(phrases);
    expect(s.openMic).toHaveBeenCalledTimes(1);
    expect(s.mics[0].stop).not.toHaveBeenCalled();
    expect(s.transcribe).toHaveBeenCalledTimes(10);
  });
  it("une transcription lente n'inverse pas l'ordre", async () => {
    const s = stage();
    const doors: Array<(t: string) => void> = [];
    s.transcribe.mockImplementation(() => new Promise<string>((r) => doors.push(r)));
    await s.conv.open(); await s.sound(0.01, 600);
    await s.sound(0.5, 400); await s.sound(0.01, 700); await s.sound(0.5, 400); await s.sound(0.01, 700);
    expect(s.conv.state.transcribing).toBe(true);
    doors[0]("première phrase"); await s.settle(); doors[1]("deuxième phrase"); await s.settle();
    expect(s.got).toEqual(["première phrase", "deuxième phrase"]);
    expect(s.conv.state.transcribing).toBe(false);
  });
  it("vide, « euh », un caractère : rien n'est envoyé, rien de rouge", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    for (const t of ["", "Euh...", "Hum.", "2", " . "]) await s.say(t);
    await s.sound(0.6, 80); await s.sound(0.01, 800);
    expect(s.got).toEqual([]);
    expect(s.states.every((x) => x.error === null)).toBe(true);
    expect(s.conv.state.phase).toBe("listening");
  });
  it("une phrase laissée en suspens attend sa fin ; sans suite, elle part seule", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    await s.say("montre les créas de"); expect(s.got).toEqual([]);
    await s.sound(0.01, HANG_MS - 600);
    await s.say("Cours Legendre");
    expect(s.got).toEqual(["montre les créas de Cours Legendre"]);
    await s.say("compare avec, euh"); await s.sound(0.01, HANG_MS + 100);
    expect(s.got.at(-1)).toBe("compare avec");
  });
  it("« Mo, pause » : plus rien ne part ; « Mo, reprends » : l'écoute revient, avec la suite dite dans la foulée", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    await s.say("Mo, pause.");
    expect(s.conv.state).toMatchObject({ phase: "paused", micOpen: true });
    const before = s.states.length;
    await s.say("tu as vu le budget de LPEV ?"); await s.say("oui vas-y"); await s.say("stop");
    expect(s.got).toEqual([]);
    expect(s.states.length).toBe(before); // nothing shown either
    await s.say("Mo, reprends.");
    expect(s.conv.state.phase).toBe("listening");
    await s.say("montre les créas de LPEV");
    await s.say("Mo, pause"); await s.say("Mo, reprends, montre le CPA de Naturalia");
    expect(s.got).toEqual(["montre les créas de LPEV", "montre le CPA de Naturalia"]);
    expect(s.openMic).toHaveBeenCalledTimes(1);
  });
  it("en pause, maintenir la touche parle quand même à Mo", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600); s.conv.pause();
    s.conv.hold(); expect(s.conv.state.held).toBe(true);
    await s.sound(0.5, 600); s.transcribe.mockResolvedValueOnce("montre les créas de LPEV"); s.conv.letGo(); await s.settle();
    expect(s.got).toEqual(["montre les créas de LPEV"]);
    expect(s.conv.state).toMatchObject({ phase: "paused", held: false });
  });
  it("coupure de parole : Mo se tait, la phrase est traitée ; son écho ne l'est pas ; « stop » bref passe", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    s.moSpeaks(true); await s.say("non, montre plutôt LPEV", 900);
    expect(s.barge).toHaveBeenCalledTimes(1);
    expect(s.got).toEqual(["non, montre plutôt LPEV"]);
    s.moSpeaks(true); await s.say("le coût par achat monte de douze", 900);
    s.moSpeaks(true); await s.say("pour cent", 300);
    expect(s.got).toHaveLength(1);
    s.moSpeaks(true); await s.say("Stop.", 300);
    expect(s.got.at(-1)).toBe("Stop.");
  });
  it("« Mo, pause » ou « fin de la conversation » dit brièvement sous la voix de Mo le fait taire aussi", async () => {
    for (const [order, phase] of [["Mo, pause.", "paused"], ["Fin de la conversation.", "off"]] as const) {
      const s = stage();
      await s.conv.open(); await s.sound(0.01, 600);
      s.moSpeaks(true); await s.say(order, 300);
      expect(s.conv.state.phase, order).toBe(phase);
      expect(s.barge, order).toHaveBeenCalledTimes(1);
    }
  });
  it("le « stop » qui a fait taire Mo est signalé ; le suivant, même aussitôt, vise le tour", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    s.moSpeaks(true); await s.say("Stop stop stop.", 900);
    await s.say("Stop.", 300);
    expect(s.got).toEqual(["Stop stop stop.", "Stop."]);
    expect(s.silenced).toEqual([true, false]);
    s.moSpeaks(true); s.conv.hold(); await s.sound(0.5, 600); s.transcribe.mockResolvedValueOnce("stop"); s.conv.letGo(); await s.settle();
    expect(s.silenced.at(-1)).toBe(true);
  });
  it("une phrase commencée sur la fin d'une réponse n'est pas perdue quand Mo finit tout seul", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    s.moSpeaks(true); await s.sound(0.5, 200); s.moSpeaks(false);
    await s.say("explique-moi la baisse du trafic", 800);
    expect(s.got).toEqual(["explique-moi la baisse du trafic"]);
    expect(s.barge).not.toHaveBeenCalled();
  });
  it("onglet masqué : micro rendu ; retour avant 10 min : il se rouvre et le dit ; après : il attend un clic", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    s.conv.hide();
    expect(s.mics[0].stop).toHaveBeenCalledTimes(1);
    expect(s.conv.state).toMatchObject({ phase: "cut", micOpen: false });
    s.wait(REOPEN_MS - 1000); s.conv.show(); await s.settle();
    expect(s.conv.state).toMatchObject({ phase: "listening", micOpen: true, notice: "Je t'écoute de nouveau" });
    s.conv.hide(); s.wait(REOPEN_MS + 1); s.conv.show(); await s.settle();
    expect(s.conv.state).toMatchObject({ phase: "cut", micOpen: false });
    expect(s.mics.every((m) => m.stop.mock.calls.length === 1)).toBe(true);
    s.conv.resume(); await s.settle();
    expect(s.conv.state.phase).toBe("listening");
  });
  it("une phrase finie juste avant de changer d'onglet n'est pas perdue ; une pause reste une pause au retour", async () => {
    const s = stage();
    let door: (t: string) => void = () => undefined;
    s.transcribe.mockImplementationOnce(() => new Promise<string>((r) => { door = r; }));
    await s.conv.open(); await s.sound(0.01, 600); await s.sound(0.5, 500); await s.sound(0.01, 700);
    s.conv.hide(); door("montre les créas de LPEV"); await s.settle();
    expect(s.got).toEqual(["montre les créas de LPEV"]);
    s.conv.show(); await s.settle(); s.conv.pause(); s.conv.hide(); s.conv.show(); await s.settle();
    expect(s.conv.state.phase).toBe("paused");
  });
  it("Terminer : micro rendu, et ce qui était en transcription est oublié", async () => {
    const s = stage();
    let door: (t: string) => void = () => undefined;
    s.transcribe.mockImplementationOnce(() => new Promise<string>((r) => { door = r; }));
    await s.conv.open(); await s.sound(0.01, 600); await s.sound(0.5, 500); await s.sound(0.01, 700);
    s.conv.close(); door("publie tout"); await s.settle();
    expect(s.mics[0].stop).toHaveBeenCalledTimes(1);
    expect(s.got).toEqual([]);
    expect(s.conv.state).toEqual(CONVERSATION_OFF);
  });
  it("15 minutes sans phrase : fermeture écrite, même si les blocs de son s'arrêtent", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600);
    s.wait(IDLE_CLOSE_MS); s.conv.tick();
    expect(s.mics[0].stop).toHaveBeenCalledTimes(1);
    expect(s.conv.state).toMatchObject({ phase: "off", micOpen: false, notice: "Conversation fermée : 15 minutes sans parler." });
  });
  it("« fin de la conversation » dite ferme le micro", async () => {
    const s = stage();
    await s.conv.open(); await s.sound(0.01, 600); await s.say("Fin de la conversation.");
    expect(s.conv.state.phase).toBe("off"); expect(s.mics[0].stop).toHaveBeenCalledTimes(1); expect(s.got).toEqual([]);
  });
  it("fermée ou masquée pendant la demande d'autorisation : le micro qui arrive en retard est rendu", async () => {
    for (const how of ["close", "hide"] as const) {
      const s = stage(); const letIn = s.openLate();
      const p = s.conv.open(); await s.settle(); s.conv[how](); letIn(); await p;
      expect(s.mics[0].stop).toHaveBeenCalledTimes(1);
      expect(s.conv.state.micOpen).toBe(false);
    }
  });
  it("micro refusé ou débranché : dit clairement, rien ne reste ouvert", async () => {
    const no = stage({ deny: "Micro refusé" }); await no.conv.open();
    expect(no.conv.state).toMatchObject({ phase: "off", error: "Micro refusé" });
    const s = stage(); await s.conv.open(); s.mics[0].lost();
    expect(s.conv.state.phase).toBe("off"); expect(s.mics[0].stop).toHaveBeenCalled();
  });
  it("une transcription en échec se dit et la conversation continue", async () => {
    const s = stage(); await s.conv.open(); await s.sound(0.01, 600);
    await s.say(new Error("Transcription impossible")); expect(s.conv.state.error).toBe("Transcription impossible");
    await s.say("montre les créas de LPEV"); expect(s.got).toEqual(["montre les créas de LPEV"]); expect(s.conv.state.error).toBeNull();
  });
});

describe("Ce qui est dit", () => {
  const kind = (t: string) => parseVoiceOrder(t)?.kind ?? null;
  it("pause, reprise, fin, silence", () => {
    for (const t of ["pause", "Mo, pause", "Mot pause.", "mets-toi en pause", "attends deux minutes", "n'écoute plus", "j'ai un appel", "ok Mo, pause s'il te plaît"]) expect(kind(t), t).toBe("pause");
    for (const t of ["Mo, reprends", "Mo on reprend", "maux reprend", "reprends", "Mo, tu es là ?", "bon merci à toi. Mo, reprends"]) expect(kind(t), t).toBe("resume");
    for (const t of ["fin de la conversation", "c'est bon merci", "merci Mo, c'est tout", "au revoir Mo", "coupe le micro", "termine la conversation"]) expect(kind(t), t).toBe("end");
    for (const t of ["stop", "arrête", "chut", "tais-toi", "Mo, stop", "stop tout", "Mo, stoppe tout", "on arrête tout"]) expect(kind(t), t).toBe("stop");
  });
  it("tels que la transcription du relais les écrit (mesuré sur trois voix de synthèse)", () => {
    for (const t of ["Nous, mets-toi en pause.", "Nu pose.", "Pose"]) expect(kind(t), t).toBe("pause");
    for (const t of ["M. reprends.", "Nous reprends.", "Nous, on reprend."]) expect(kind(t), t).toBe("resume");
    for (const t of ["No stop.", "Mo stop."]) expect(kind(t), t).toBe("stop");
    for (const t of ["Au revoir, mot.", "Au revoir M.", "C'est bon, merci."]) expect(kind(t), t).toBe("end");
    expect(isMumble("Ну.")).toBe(true);
    for (const t of ["nous reprenons le rapport", "on reprend", "nous", "pose la carte à gauche"]) expect(kind(t), t).toBeNull();
  });
  it("ne vole pas une vraie demande", () => {
    for (const t of ["coupe tout", "stop tout le budget de LPEV", "mets la campagne en pause", "mets-la en pause", "merci", "c'est bon", "coupe la deuxième", "arrête la campagne Noël", "on reprend le rapport de LPEV", "montre les pubs en pause", "fin de mois pour Naturalia", "attends les chiffres de LPEV"]) expect(kind(t), t).toBeNull();
  });
  it("marmonnements, suspens, corrections, écho", () => {
    for (const t of ["", "a", "euh", "Hum hum", "..."]) expect(isMumble(t), t).toBe(true);
    for (const t of ["oui", "ok", "euh le CPA"]) expect(isMumble(t), t).toBe(false);
    for (const t of ["les créas de", "compare avec", "et", "montre, euh"]) expect(endsHanging(t), t).toBe(true);
    for (const t of ["garde-la", "les créas de LPEV", "tu viens avec ?"]) expect(endsHanging(t), t).toBe(false);
    for (const t of ["non, plutôt LPEV", "non je voulais Naturalia", "plutôt les créas de LPEV"]) expect(isCorrection(t), t).toBe(true);
    for (const t of ["non", "non merci", "montre plutôt LPEV"]) expect(isCorrection(t), t).toBe(false);
    expect(isEcho("le coût par achat monte", "Le coût par achat monte de 12 %.")).toBe(true);
    expect(isEcho("montre les créas de LPEV", "Le coût par achat monte de 12 %.")).toBe(false);
  });
  it("file d'attente : trois phrases dans l'ordre, la quatrième refusée, ✕ en retire une, une correction passe devant", () => {
    let q: QueuedPhrase[] = [];
    for (let i = 1; i <= 3; i++) { const r = enqueuePhrase(q, { id: i, text: `p${i}`, via: "conversation" }); expect(r.accepted).toBe(true); q = r.queue; }
    const full = enqueuePhrase(q, { id: 4, text: "p4", via: "conversation" });
    expect(full.accepted).toBe(false); expect(full.queue.map((x) => x.text)).toEqual(["p1", "p2", "p3"]);
    expect(dropPhrase(q, 2).map((x) => x.id)).toEqual([1, 3]);
    expect(enqueuePhrase(q, { id: 5, text: "non, plutôt LPEV", via: "conversation" }, true).queue.map((x) => x.id)).toEqual([5, 1, 2, 3]);
  });
  it("changer de page avec des phrases en attente : elles sont citées, pas envoyées ailleurs", () => {
    expect(leftBehind([{ id: 1, text: "montre le CPA", via: "text" }])).toBe("Tu as changé de page : « montre le CPA » n'a pas été envoyée.");
    expect(leftBehind([{ id: 1, text: "montre le CPA", via: "text" }, { id: 2, text: "et les créas", via: "text" }])).toContain("« montre le CPA », « et les créas » n'ont pas été envoyées");
  });
  it("répondre à des puces par la voix", () => {
    const clients = ["Naturalia", "LPEV", "Cours Legendre"];
    expect(pickChip("Naturalia.", clients)).toBe(0); expect(pickChip("pour Cours Legendre", clients)).toBe(2);
    expect(pickChip("la deuxième", clients)).toBe(1); expect(pickChip("2", clients)).toBe(1); expect(pickChip("la dernière", clients)).toBe(2); expect(pickChip("5", clients)).toBeNull();
    expect(pickChip("Legendre", clients)).toBe(2);
    for (const t of ["oui", "montre le CPA de Naturalia ce mois-ci par campagne", "stop", ""]) expect(pickChip(t, clients), t).toBeNull();
    expect(pickChip("cette semaine", ["Cette semaine", "La semaine dernière"])).toBe(0);
    expect(pickChip("semaine", ["Cette semaine", "La semaine dernière"])).toBeNull();
  });
  it("un état = une phrase", () => {
    const on: ConversationState = { ...CONVERSATION_OFF, phase: "listening", micOpen: true };
    const o = { working: null, speaking: false };
    expect(conversationSign(CONVERSATION_OFF, o)).toBeNull();
    expect(conversationSign(on, o)).toEqual({ sign: "listening", label: "Je t'écoute" });
    expect(conversationSign({ ...on, phase: "hearing" }, { working: "je cherche", speaking: false })?.sign).toBe("hearing");
    expect(conversationSign(on, { working: "je cherche · 4 s", speaking: false })).toEqual({ sign: "working", label: "je cherche · 4 s" });
    expect(conversationSign(on, { working: null, speaking: true })?.sign).toBe("speaking");
    expect(conversationSign({ ...on, phase: "paused" }, { working: "x", speaking: true })?.sign).toBe("paused");
    expect(conversationSign({ ...on, phase: "cut", micOpen: false }, o)?.label).toBe("Micro coupé");
    expect(conversationSign({ ...on, noisy: true }, o)?.sign).toBe("noisy");
  });
});
