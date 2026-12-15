/**
 * The extension's window: the only place where this Chrome, or one tab of it, is
 * given to Mo. That click is the agreement — Mo cannot give it.
 * activeTab opens the address of this one tab, at this click, nothing else.
 */
import { siteVerdict } from "./rules.mjs";

const $ = (id) => document.getElementById(id);
const ask = (msg) => chrome.runtime.sendMessage(msg);
const main = $("main");
$("cancel").onclick = () => window.close();

function show({ title, where = "", text, button, act, second, secondAct }) {
  $("title").textContent = title; $("where").textContent = where; $("where").hidden = !where; $("text").textContent = text;
  main.hidden = !button;
  $("second").hidden = !second; if (second) { $("second").textContent = second; $("second").onclick = secondAct; }
  if (button) { main.textContent = button; main.onclick = act; main.focus(); }
}

const [status, [tab]] = await Promise.all([ask({ t: "status" }), chrome.tabs.query({ active: true, currentWindow: true })]);
$("who").textContent = status.mo ? `Connecté à Mo${status.who ? ` : ${status.who}` : ""}` : "";
$("who").hidden = !status.mo;
const site = siteVerdict(tab?.url ?? "");
const stop = { button: "Arrêter le partage", act: async () => { await ask({ t: "stop" }); window.close(); } };

/** One click, its wait, its answer in words. */
const go = (msg, label) => async () => {
  main.disabled = true; $("second").disabled = true; main.textContent = "Liaison…"; $("error").hidden = true;
  const r = await ask(msg);
  if (r?.ok) { window.close(); return; }
  main.disabled = false; $("second").disabled = false; main.textContent = label; $("error").textContent = r?.error || "Le partage n'a pas démarré."; $("error").hidden = false;
};
const one = go({ t: "share", tabId: tab?.id }, "Réessayer");
const LIMITS = "Il ne publie pas, n'enregistre pas et ne paie pas. Chrome affichera un bandeau gris : c'est normal.";
const revoke = { second: "Ne plus autoriser Mo dans ce Chrome", secondAct: go({ t: "all", on: false }, "Réessayer") };

if (status.sharing && status.sharing.tabId === tab?.id) show({ title: "Mo voit cet onglet", text: "Un clic ou une touche dans la page suffit pour reprendre la main.", ...stop, ...(status.all ? revoke : {}) });
else if (status.all) show({
  title: "Mo est autorisé dans ce Chrome", text: `Demande-lui d'ouvrir Meta, Google Ads ou TikTok : il ouvre la page lui-même.${status.mo ? "" : " Il faut que Mo soit ouvert."}`,
  ...(!status.mo ? { button: "Ouvrir Mo", act: async () => { await ask({ t: "openMo" }); window.close(); } } : site.ok ? { button: "Travailler dans cet onglet", act: one } : status.sharing ? stop : {}), ...revoke,
});
else if (!status.mo) show({ title: "Ouvre d'abord Mo", text: "Mo doit être ouvert dans ce Chrome pour voir un onglet.", button: "Ouvrir Mo", act: async () => { await ask({ t: "openMo" }); window.close(); } });
else show({
  title: "Autoriser Mo dans ton Chrome ?", where: "Meta, Google Ads, Analytics, Tag Manager, Merchant Center, TikTok",
  text: `Une seule fois. Mo pourra ouvrir ces pages, les lire, cliquer et remplir, quand tu le lui demandes. Il ne voit aucun autre site. ${LIMITS}`,
  button: "Autoriser Mo", act: go({ t: "all", on: true }, "Réessayer"),
  ...(site.ok ? { second: `Seulement cet onglet (${site.name} · ${new URL(tab.url).hostname})`, secondAct: one } : {}),
});
