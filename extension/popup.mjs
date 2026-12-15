/**
 * The extension's window: the only place where a tab is shared. The person sees
 * the site, says yes, and that click is the agreement — Mo cannot give it.
 * activeTab opens the address of this one tab, at this click, nothing else.
 */
import { siteVerdict, SITE_REFUSAL } from "./rules.mjs";

const $ = (id) => document.getElementById(id);
const ask = (msg) => chrome.runtime.sendMessage(msg);
const main = $("main");
$("cancel").onclick = () => window.close();

function show({ title, where = "", text, button, act }) {
  $("title").textContent = title; $("where").textContent = where; $("where").hidden = !where; $("text").textContent = text;
  main.hidden = !button;
  if (button) { main.textContent = button; main.onclick = act; main.focus(); }
}

const [status, [tab]] = await Promise.all([ask({ t: "status" }), chrome.tabs.query({ active: true, currentWindow: true })]);
$("who").textContent = status.mo ? `Connecté à Mo${status.who ? ` : ${status.who}` : ""}` : "";
$("who").hidden = !status.mo;
const site = siteVerdict(tab?.url ?? "");
const stop = { button: "Arrêter le partage", act: async () => { await ask({ t: "stop" }); window.close(); } };

if (status.sharing && status.sharing.tabId === tab?.id) show({ title: "Mo voit cet onglet", text: "Un clic ou une touche dans la page suffit pour reprendre la main.", ...stop });
else if (!status.mo) show({ title: "Ouvre d'abord Mo", text: "Mo doit être ouvert dans ce Chrome pour voir un onglet.", button: "Ouvrir Mo", act: async () => { await ask({ t: "openMo" }); window.close(); } });
else if (!site.ok) show({ title: "Mo ne travaille pas sur cette page", text: SITE_REFUSAL[site.why], ...(status.sharing ? stop : {}) });
else {
  show({
    title: "Partager cet onglet avec Mo ?", where: `${site.name} · ${new URL(tab.url).hostname}`,
    text: `Mo peut lire cette page, cliquer et remplir. Il ne publie pas, n'enregistre pas et ne paie pas. Chrome affichera un bandeau gris : c'est normal.${status.sharing ? " L'autre onglet partagé sera libéré." : ""}`,
    button: "Partager cet onglet",
    act: async () => {
      main.disabled = true; main.textContent = "Liaison…"; $("error").hidden = true;
      const r = await ask({ t: "share", tabId: tab.id });
      if (r?.ok) { window.close(); return; }
      main.disabled = false; main.textContent = "Réessayer"; $("error").textContent = r?.error || "Le partage n'a pas démarré."; $("error").hidden = false;
    },
  });
}
