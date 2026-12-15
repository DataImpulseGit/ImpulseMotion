import { describe, expect, it } from "vitest";
import { Ledger, elementLine, frameAllowed, isSecret, judgeClick, judgeKey, judgeType, maskTokens, openAddress, readable, reservedLabel, siteVerdict } from "../../extension/rules.mjs";
import { CLICKABLE_LABELS, RESERVED_LABELS, button, el } from "./mon-chrome-cases";

describe("Mon Chrome — sites", () => {
  it("ouvre les outils de l'agence, hôte exact", () => {
    for (const ok of ["https://ads.google.com/aw/campaigns?ocid=1", "https://adsmanager.facebook.com/adsmanager/manage/campaigns", "https://business.facebook.com/latest/home", "https://www.facebook.com/ads/library/?q=naturalia", "https://analytics.google.com/analytics/web/#/p123/reports", "https://tagmanager.google.com/#/container", "https://merchants.google.com/mc/overview", "https://ads.tiktok.com/i18n/dashboard"]) expect(siteVerdict(ok), ok).toMatchObject({ ok: true });
  });
  it("refuse tout le reste de Google et de Facebook, les faux domaines et les adresses truquées", () => {
    for (const bad of ["https://mail.google.com/mail/u/0", "https://drive.google.com", "https://accounts.google.com/signin", "https://www.google.com", "https://google.com", "https://ads.google.com.exemple.fr", "https://ads.google.com@exemple.fr/", "https://moi@ads.google.com/", "https://ads.google.com:8443/", "http://ads.google.com", "https://www.facebook.com/", "https://www.facebook.com/messages/t/1", "https://www.facebook.com/ads/libraryfausse", "https://faux-ads.google.com", "chrome://settings", "file:///etc/passwd", "javascript:alert(1)", "about:blank", ""]) expect(siteVerdict(bad).ok, bad).toBe(false);
  });
  it("sur un site ouvert, les pages de connexion, de paiement et de messages restent fermées", () => {
    expect(siteVerdict("https://business.facebook.com/business/loginpage/")).toEqual({ ok: false, why: "login" });
    expect(siteVerdict("https://ads.tiktok.com/i18n/login")).toEqual({ ok: false, why: "login" });
    expect(siteVerdict("https://www.facebook.com/adsmanager/%6Cogin")).toEqual({ ok: false, why: "login" });
    expect(siteVerdict("https://ads.google.com/aw/billing/summary")).toEqual({ ok: false, why: "money" });
    for (const u of ["https://business.facebook.com/settings/system-users", "https://business.facebook.com/latest/settings/system_users?business_id=1", "https://business.facebook.com/settings/people/1", "https://business.facebook.com/latest/settings/partners", "https://ads.google.com/aw/apicenter", "https://ads.google.com/aw/accountaccess/users", "https://analytics.google.com/analytics/web/#/a1p2/admin/suiteusermanagement/account"]) expect(siteVerdict(u), u).toEqual({ ok: false, why: "admin" });
    expect(siteVerdict("https://business.facebook.com/events_manager2/list/pixel/1/settings").ok).toBe(true);
    expect(siteVerdict("https://business.facebook.com/latest/inbox/all")).toEqual({ ok: false, why: "mail" });
  });
  it("cadres : la liste, ou une page blanche écrite par un parent ouvert", () => {
    expect(frameAllowed("about:srcdoc", true)).toBe(true);
    expect(frameAllowed("about:srcdoc", false)).toBe(false);
    expect(frameAllowed("https://payments.google.com/x", true)).toBe(false);
  });
  it("open n'accepte que la liste", () => {
    expect(openAddress("ads.google.com")).toBe("https://ads.google.com");
    expect(openAddress("mail.google.com")).toBeNull();
    expect(openAddress("")).toBeNull();
  });
});

describe("Mon Chrome — clics réservés à la personne", () => {
  it.each(RESERVED_LABELS)("refuse « %s »", (label) => { expect(judgeClick(button(label))).toMatchObject({ ok: false, code: "reserved" }); });
  it.each(CLICKABLE_LABELS)("laisse « %s »", (label) => { expect(judgeClick(button(label))).toEqual({ ok: true }); });

  it("lit tous les noms de l'élément, pas seulement le premier", () => {
    expect(judgeClick(el({ name: "Suivant", labels: ["Suivant", "Publier"] })).ok).toBe(false);
  });
  it("ne se laisse pas tromper par la casse, les accents, les espaces ou un caractère invisible", () => {
    for (const l of ["PUBLIER", "Pu​blier", "  publier  la campagne", "Ｐublier", "Réactiver", "Réactiver"]) expect(reservedLabel(l), l).not.toBeNull();
  });
  it("libellé illisible : vide, icône, deux alphabets mêlés", () => {
    for (const l of ["", "", "×", "Рublier", "x".repeat(200)]) expect(judgeClick(button(l)).ok, l).toBe(false);
    expect(readable("Рublier")).toBe(false);
    expect(judgeClick(null).ok).toBe(false);
    expect(judgeClick({ kind: "frame", labels: [] }).ok).toBe(false);
  });
  it("interrupteurs, fichiers et pastille : jamais, quel que soit le libellé", () => {
    for (const kind of ["switch", "file"]) expect(judgeClick(el({ name: "Suivant", labels: ["Suivant"], kind })).ok).toBe(false);
    expect(judgeClick({ own: true, labels: ["Suivant"], kind: "button" }).ok).toBe(false);
  });
  it("« Appliquer » ferme un calendrier, mais n'applique ni recommandation ni budget", () => {
    expect(judgeClick(button("Appliquer", "Période personnalisée Date de début Date de fin Comparer Annuler Appliquer")).ok).toBe(true);
    expect(judgeClick(button("Appliquer")).ok).toBe(false);
    expect(judgeClick(button("Appliquer", "Recommandation : augmentez votre budget, 30 derniers jours")).ok).toBe(false);
    expect(judgeClick(button("Tout appliquer", "Filtres")).ok).toBe(false);
  });
  it("« OK » suit la fenêtre qui l'entoure", () => {
    expect(judgeClick(button("OK", "Colonnes affichées Impressions Clics Annuler OK")).ok).toBe(true);
    expect(judgeClick(button("OK", "Supprimer 3 campagnes ? Annuler OK")).ok).toBe(false);
    expect(judgeClick(button("Oui")).ok).toBe(false);
  });
  it("fenêtre qui engage : aucun bouton, quel que soit son libellé, sauf pour en sortir", () => {
    const near = "Supprimer la campagne ? Cette action est définitive.";
    for (const l of ["Continuer", "Oui, continuer", "Oui", "Suivant", "Procéder", "Proceed", "Next", "D'accord", "Go", "J'ai compris", "Créer", "Voir"]) {
      expect(judgeClick(button(l, near)), l).toMatchObject({ ok: false, code: "reserved" });
      expect(judgeClick(el({ name: l, kind: "link", near })).ok, `lien ${l}`).toBe(false);
    }
    for (const l of ["Annuler", "Fermer", "Retour", "Cancel", "Close", "Back"]) expect(judgeClick(button(l, near)).ok, l).toBe(true);
    // Un nom rassurant ne couvre pas l'autre ; « Annuler » n'est plus une sortie quand c'est la question.
    expect(judgeClick(el({ name: "Fermer", labels: ["Fermer", "Poursuivre"], near })).ok).toBe(false);
    expect(judgeClick(button("Annuler", "Annuler l'abonnement ? Supprimer aussi les données")).ok).toBe(false);
    for (const q of ["Payer 50 € ?", "Dissocier ce compte ?", "Créer 3 campagnes ?", "Envoyer la demande", "Donner l'accès à ce partenaire"]) expect(judgeClick(button("Continuer", q)).ok, q).toBe(false);
  });
  it("une fenêtre qui n'engage pas, un choix dans une fenêtre, un menu : Mo continue", () => {
    expect(judgeClick(button("Continuer", "Créer une campagne Choisissez un objectif Notoriété Trafic Ventes Annuler Continuer")).ok).toBe(true);
    const near = "Modifier l'audience Pays Âge Annuler Enregistrer";
    for (const kind of ["tab", "option", "radio", "checkbox"]) expect(judgeClick(el({ name: "France", kind, near })).ok, kind).toBe(true);
    expect(judgeClick(el({ name: "Pays", popup: true, near })).ok).toBe(true);
    for (const l of ["15", "mardi 15 décembre 2026", "Mois suivant"]) expect(judgeClick(button(l, "Dates Annuler Mettre à jour")).ok, l).toBe(true);
    expect(judgeClick(button("supprimer 3 campagnes", "Dates Mettre à jour")).ok).toBe(false);
    const menu = { near: "Modifier Dupliquer Supprimer", menu: true };
    expect(judgeClick(el({ name: "Modifier", ...menu })).ok).toBe(true);
    for (const l of ["Supprimer", "Dupliquer", "Continuer"]) expect(judgeClick(el({ name: l, ...menu })).ok, l).toBe(false);
  });
  it("« Créer » ouvre un assistant, il n'en valide pas un : ni dans une fenêtre, ni dans un formulaire", () => {
    for (const l of ["Créer", "Ajouter", "Create", "Créer une audience"]) {
      expect(judgeClick(button(l)).ok, l).toBe(true);
      expect(judgeClick(el({ name: l, near: "Campagne Ensemble Publicité", menu: true })).ok, `${l} (menu)`).toBe(true);
      expect(judgeClick(button(l, "Nouvelle audience Nom Pays")).ok, `${l} (fenêtre)`).toBe(false);
      expect(judgeClick(el({ name: l, form: true })).ok, `${l} (formulaire)`).toBe(false);
      expect(judgeClick(el({ name: l, submit: "Créer" })).ok, `${l} (envoi)`).toBe(false);
    }
  });
});

describe("Mon Chrome — clavier et saisie", () => {
  const field = el({ name: "Nom", labels: ["Nom"], kind: "field", role: "input:text" });
  const search = el({ name: "Rechercher", labels: ["Rechercher"], kind: "search", role: "input:search" });
  it("Entrée : recherche et liste seulement", () => {
    expect(judgeKey("Enter", search).ok).toBe(true);
    expect(judgeKey("Enter", el({ kind: "combo", active: "France" })).ok).toBe(true);
    for (const kind of ["field", "button", "link", "switch", "checkbox", "option", "none", "select"]) expect(judgeKey("Enter", el({ kind })).ok, kind).toBe(false);
    expect(judgeKey("Enter", el({ kind: "combo", active: "Activer" })).ok).toBe(false);
    expect(judgeKey("Enter", { ...search, submit: "Enregistrer" }).ok).toBe(false);
    expect(judgeKey("Enter", null).ok).toBe(false);
    expect(judgeKey("Enter", { ...search, submit: "Continuer", near: "Supprimer la campagne ?" }).ok).toBe(false);
    expect(judgeKey("Enter", { ...search, submit: "Créer" }).ok).toBe(false);
    expect(judgeKey("Enter", { ...search, submit: "Rechercher", near: "Audiences Annuler Enregistrer" }).ok).toBe(true);
  });
  it("Espace et les touches inconnues sont refusées, les flèches ne changent pas un réglage", () => {
    for (const k of [" ", "Space", "F5", "a", "Control", ""]) expect(judgeKey(k, search).ok).toBe(false);
    for (const kind of ["select", "radio", "slider", "switch"]) expect(judgeKey("ArrowDown", el({ kind })).ok).toBe(false);
    expect(judgeKey("ArrowDown", el({ kind: "none" })).ok).toBe(true);
    expect(judgeKey("Delete", el({ kind: "none" })).ok).toBe(false);
    expect(judgeKey("Backspace", field).ok).toBe(true);
  });
  it("saut de ligne, tabulation et caractères de contrôle refusés", () => {
    for (const t of ["a\nb", "a\r", "a\tb", "a b", "a\u0085b", "\u0000"]) expect(judgeType(field, t).ok).toBe(false);
    expect(judgeType(field, "Noël 2026 — 50 €").ok).toBe(true);
    expect(judgeType(field, "x", { enter: true }).ok).toBe(false);
    expect(judgeType(search, "x", { enter: true }).ok).toBe(true);
    expect(judgeType(button("Suivant"), "x").ok).toBe(false);
    expect(judgeType(null, "x").ok).toBe(false);
  });
  it("liste native : l'option est jugée comme un bouton", () => {
    expect(judgeType(el({ kind: "select" }), "Ventes").ok).toBe(true);
    expect(judgeType(el({ kind: "select" }), "Activer").ok).toBe(false);
  });
  it("mots de passe, codes et cartes : ni saisie, ni clic, ni touche", () => {
    for (const l of ["Mot de passe", "Password", "new-password", "Code de vérification", "Verification code", "one-time-code", "Numéro de carte", "Card number", "CVV", "cryptogramme visuel", "IBAN", "cc-number", "Access token", "Jeton d'accès", "Token", "Developer token", "Jeton de développeur", "Secret value", "Valeur secrète", "Code secret", "App secret", "Secret"]) {
      const f = el({ name: l, labels: [l], kind: "field", role: "input:text" });
      expect(isSecret(f), l).toBe(true);
      expect(judgeType(f, "x"), l).toMatchObject({ ok: false, code: "secret" });
      expect(judgeClick(f).ok, l).toBe(false);
      expect(judgeKey("Backspace", f).ok, l).toBe(false);
    }
    for (const l of ["Code promo", "Nom de la campagne", "Victoria's Secret", "Budget", "Code postal", "Carte produit"]) expect(isSecret(el({ name: l, labels: [l], kind: "field" })), l).toBe(false);
    expect(judgeType({ ...field, secret: true }, "x").ok).toBe(false);
  });
});

describe("Mon Chrome — à qui est ce clic", () => {
  it("reconnaît ceux de Mo une seule fois, et arrête Mo pour tout autre", () => {
    const l = new Ledger(1000);
    l.expect({ k: "p", frame: "|A", x: 100, y: 50 }, 0);
    expect(l.seen({ k: "p", frame: "|A", x: 300, y: 50 }, 10)).toBe("person");
    expect(l.seen({ k: "p", frame: "|B", x: 100, y: 50 }, 10)).toBe("person");
    expect(l.seen({ k: "p", frame: "|A", x: 101, y: 50 }, 10)).toBe("mo");
    expect(l.seen({ k: "p", frame: "|A", x: 100, y: 50 }, 10)).toBe("person");
    l.expect({ k: "k", frame: "|A", key: "Enter" }, 0);
    expect(l.seen({ k: "k", frame: "|A", key: "" }, 10)).toBe("person");
    expect(l.seen({ k: "k", frame: "|A", key: "Enter" }, 2000)).toBe("person");
  });
});

it("une ligne du relevé", () => {
  expect(elementLine({ role: "input:text", name: "Budget", value: "20", disabled: true }, 3)).toBe("[3] input:text « Budget » = 20 (inactif)");
  expect(elementLine({ role: "button", name: "Suivant" }, 0)).toBe("[0] button « Suivant »");
});

it("jetons et clés masqués ; les noms de pubs, longs et sans espace, restent", () => {
  const hex = "9f8e7d6c5b4a39281706f5e4d3c2b1a0"; const dev = "Ab3dE7gH9jK2mN5pQ8sT1v";
  for (const t of [`EAAG${"mZ0x3".repeat(8)}`, "ya29.a0AfH6SMBx7yQ2k9", hex, dev, "kJ8s7Dh2Lq0Zx9Vb3Nn5Mm1Pp6Ww4Rr8Tt"]) {
    expect(maskTokens(`Jeton : ${t} copié`), t).toBe("Jeton : [masqué] copié");
    expect(maskTokens(maskTokens(t))).toBe("[masqué]");
  }
  for (const n of ["SGL_IMG_S-Pulse_V-CAD_C-Parent_Visu-Fille_Co-Checklist_M-AiderMonEnfant", "FR_META_2026-12_PROSP_V2_Noel2026_Carrousel3", "https://www.naturalia.fr/boutique/produits-bio-en-promotion", "120210987654321098", "act_1234567890123456", "NAT_VID_UGC-Lisa-Hook3-15s_4x5_Dec2026_LandingPanierBio"]) expect(maskTokens(n), n).toBe(n);
});
