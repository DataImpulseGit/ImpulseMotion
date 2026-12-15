/**
 * What runs INSIDE the shared page, in an isolated world: the page's own scripts
 * can neither see it nor change it. It is given to Chrome as source (driver.mjs),
 * so installPage must stay self-contained — no import, no outer variable.
 *
 * It describes (the numbered relevé, the element under a point, the focused
 * one), fills a field, draws the frame and the pill the person sees, and says
 * when a click or a key happened. It never sends a typed character: a key is
 * named only when it is a command key (Enter, Tab…), and the value of a secret
 * field never leaves this function.
 *
 * It starts with the page itself, before anybody told it whether the page is on
 * the list: until then a click or a key is kept here, then reported (the page is
 * on the list) or forgotten (it is not). Nothing the person does while a page
 * loads is lost, and nothing leaves a page Mo may not see.
 */
export function installPage(cfg, mask = (t) => t) {
  if (globalThis.__mo) return true;
  const secretRe = new RegExp(cfg.secret);
  const NAMED = new Set(cfg.keys);
  const bare = (t, max = 90) => String(t || "").replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
  /** What leaves the page: a key or a token is hidden before the text is cut (rules.mjs maskTokens). */
  const clean = (t, max = 90) => bare(mask(bare(t, 4000)), max);
  const fold = (t) => bare(t, 400).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’‘`´]/g, "'").replace(/_/g, " ").toLowerCase();
  const parentOf = (el) => el.assignedSlot || el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  const within = (el, box) => { for (let n = el; n; n = parentOf(n)) if (n === box) return true; return false; };
  const SEL = "a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=combobox],[role=textbox],[role=searchbox],[contenteditable]:not([contenteditable=false])";
  /** null: not told yet · true: reported · false: nothing is listened to. */
  let hears = null; let early = [];
  /** An element keeps its number as long as it is in the page: the same one from a relevé to the next, whoever asked for it. */
  const numbers = new WeakMap(); let refs = new Map(); let nextRef = 1;
  const refOf = (el) => { let n = numbers.get(el); if (!n) { n = nextRef++; numbers.set(el, n); } refs.set(n, new WeakRef(el)); return n; };
  const byRef = (n) => { const el = refs.get(n)?.deref(); return el && el.isConnected ? el : null; };
  let host = null; let ui = null; let live = false; let lastBeat = 0; let markedAt = 0;

  // ── Describing one element ─────────────────────────────────────────────────────────────────────────
  const roleOf = (el) => { const tag = el.tagName.toLowerCase(); return el.getAttribute("role") || (tag === "a" ? "link" : tag === "input" ? `input:${el.type || "text"}` : tag); };
  function labelledBy(el) { const root = el.getRootNode(); return String(el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean).map((id) => { try { return root.getElementById?.(id)?.textContent || ""; } catch { return ""; } }).join(" "); }
  /** The words of a <label>, without those of the field it wraps (the options of a list are not its name). */
  const wordsOf = (label, el) => { if (!label.contains(el)) return label.innerText; let t = ""; const walk = (n) => { if (n === el) return; if (n.nodeType === 3) t += ` ${n.data}`; else for (const c of n.childNodes) walk(c); }; walk(label); return t; };
  const controlLabel = (el) => { try { return el.labels && el.labels.length ? Array.from(el.labels).map((l) => wordsOf(l, el)).join(" ") : ""; } catch { return ""; } };
  const isButtonInput = (el) => el.tagName === "INPUT" && /^(submit|button|reset|image)$/.test(el.type);
  const inner = (el) => (/^(input|textarea|select)$/i.test(el.tagName) ? "" : el.innerText || el.textContent || "");
  /** The name shown in the relevé. */
  const nameOf = (el) => clean(el.getAttribute("aria-label") || labelledBy(el) || controlLabel(el) || el.getAttribute("placeholder") || el.getAttribute("title") || (isButtonInput(el) ? el.value : inner(el)) || el.getAttribute("name") || el.getAttribute("alt"));
  /** Everything that names it: a reassuring aria-label does not hide a « Publier » written on the button. */
  function labelsOf(el) {
    const out = [el.getAttribute("aria-label"), labelledBy(el), controlLabel(el), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("alt"), el.getAttribute("data-tooltip"), el.getAttribute("aria-description"), isButtonInput(el) ? el.value : inner(el)];
    for (const n of Array.from(el.querySelectorAll("[aria-label],[title],img[alt],svg title")).slice(0, 12)) out.push(n.getAttribute("aria-label"), n.getAttribute("title"), n.getAttribute("alt"), n.tagName.toLowerCase() === "title" ? n.textContent : "");
    return Array.from(new Set(out.map((t) => clean(t, 240)).filter(Boolean))).slice(0, 16);
  }
  const looksSwitch = (el) => { for (let n = el, i = 0; n && i < 3; n = parentOf(n), i++) { const c = typeof n.className === "string" ? n.className : ""; if (/(^|[\s_-])(switch|toggle)/i.test(c) && !/dropdown|menu/i.test(c)) return true; } return false; };
  function kindOf(el) {
    const tag = el.tagName.toLowerCase(); const role = el.getAttribute("role") || ""; const type = tag === "input" ? el.type : "";
    if (role === "switch" || (role === "button" && el.hasAttribute("aria-checked"))) return "switch";
    if (type === "checkbox" || role === "checkbox" || role === "menuitemcheckbox") return looksSwitch(el) ? "switch" : "checkbox";
    if (type === "radio" || role === "radio" || role === "menuitemradio") return "radio";
    if (type === "range" || role === "slider") return "slider";
    if (type === "file") return "file";
    if (isButtonInput(el)) return "button";
    if (tag === "select") return "select";
    const text = tag === "input" || tag === "textarea" || el.isContentEditable;
    if (text) {
      if (type === "search" || role === "searchbox" || /\b(recherch\w*|search|filtrer|filter)\b/.test(fold(`${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""}`))) return "search";
      if (tag === "input" && (role === "combobox" || /^(list|both)$/.test(el.getAttribute("aria-autocomplete") || "") || el.getAttribute("aria-haspopup") === "listbox")) return "combo";
      return "field";
    }
    if (role === "option") return "option";
    if (role === "tab") return "tab";
    if (role === "link" || tag === "a") return "link";
    return el.matches(SEL) ? "button" : "none";
  }
  function secretOf(el, kind) {
    if (!["field", "search", "combo"].includes(kind)) return false;
    if (el.type === "password") return true;
    const auto = fold(el.getAttribute("autocomplete"));
    if (/password|one-time|^cc-| cc-/.test(auto)) return true;
    try { const s = getComputedStyle(el).webkitTextSecurity; if (s && s !== "none") return true; } catch { /* none */ }
    return secretRe.test(fold([nameOf(el), controlLabel(el), el.getAttribute("name"), el.id, el.getAttribute("placeholder")].filter(Boolean).join(" ; ")));
  }
  /** The text of the dialog or the menu around it: « OK » and « Appliquer » are judged with it. */
  function nearOf(el) {
    for (let n = parentOf(el), i = 0; n && n !== document.body && i < 30; n = parentOf(n), i++) {
      const role = n.getAttribute("role") || "";
      const cls = typeof n.className === "string" ? n.className : "";
      if (n.tagName === "DIALOG" || /^(dialog|alertdialog|menu|listbox|tooltip)$/.test(role) || n.getAttribute("aria-modal") === "true" || /(^|[\s_-])(popup|popover|dropdown|modal|dialog)/i.test(cls)) {
        const t = mask(bare(n.innerText, 20_000));
        const title = clean(String(n.innerText || "").split("\n").find((l) => bare(l)), 120);
        // Its question is at the top, its buttons at the bottom: both ends are kept.
        return { near: t.length > 1200 ? `${t.slice(0, 600)} … ${t.slice(-590)}` : t, ...(title ? { title } : {}), ...(/^(menu|listbox)$/.test(role) ? { menu: true } : {}) };
      }
    }
    return { near: "" };
  }
  const inForm = (el) => { for (let n = parentOf(el), i = 0; n && i < 40; n = parentOf(n), i++) if (n.tagName === "FORM" || n.getAttribute("role") === "form") return true; return false; };
  const opensList = (el) => el.getAttribute("role") === "combobox" || /^(true|menu|listbox|tree|grid)$/.test(el.getAttribute("aria-haspopup") || "");
  /** « Modifier » twenty times in a table: the first words of its line say which one. */
  function rowOf(el, known) {
    for (let n = parentOf(el), i = 0; n && i < 14; n = parentOf(n), i++) {
      if (n.tagName !== "TR" && n.getAttribute("role") !== "row") continue;
      let t = known?.get(n);
      if (t === undefined) { t = clean(String(n.innerText || "").split(/[\n\t]+/).find((w) => /\p{L}{3}/u.test(w)), 60); known?.set(n, t); }
      return t;
    }
    return "";
  }
  function describe(el) {
    const row = rowOf(el); const kind = kindOf(el); const secret = secretOf(el, kind); const labels = labelsOf(el);
    // A button inside a button: the outer label counts too.
    for (let n = parentOf(el), i = 0; n && i < 5; n = parentOf(n), i++) if (n.matches("button,a[href],[role=button],[role=link],[role=menuitem],[role=switch],[role=option]")) labels.push(...labelsOf(n).filter((l) => l.length <= 160));
    const outerSwitch = kind !== "switch" && (() => { for (let n = parentOf(el), i = 0; n && i < 3; n = parentOf(n), i++) if (n.getAttribute("role") === "switch") return true; return false; })();
    const submit = el.form ? Array.from(el.form.elements).find((b) => (b.tagName === "BUTTON" && b.type === "submit") || (b.tagName === "INPUT" && /^(submit|image)$/.test(b.type))) : null;
    const activeId = el.getAttribute("aria-activedescendant");
    const active = activeId ? el.getRootNode().getElementById?.(activeId) : null;
    return {
      role: roleOf(el), name: nameOf(el), labels: labels.slice(0, 24), kind: outerSwitch ? "switch" : kind, ...(row ? { row } : {}),
      ...(secret ? { secret: true } : {}), ...(el.disabled || el.getAttribute("aria-disabled") === "true" ? { disabled: true } : {}),
      ...nearOf(el), ...(el.form || inForm(el) ? { form: true } : {}), ...(opensList(el) ? { popup: true } : {}), ...(submit ? { submit: clean(submit.value || submit.innerText || submit.getAttribute("aria-label")) || "valider" } : {}), ...(active ? { active: clean(active.innerText || active.getAttribute("aria-label")) } : {}),
    };
  }

  // ── Finding ────────────────────────────────────────────────────────────────────────────────────────
  function deepAt(x, y) { let el = document.elementFromPoint(x, y); while (el && el.shadowRoot) { const d = el.shadowRoot.elementFromPoint(x, y); if (!d || d === el) break; el = d; } return el; }
  function ownerOf(el) { for (let n = el, i = 0; n && i < 12; n = parentOf(n), i++) { if (n.tagName === "LABEL" && n.control) return n.control; if (n.matches(SEL)) return n; } return null; }
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const centre = (el) => { const r = el.getBoundingClientRect(); const l = Math.max(0, r.left), t = Math.max(0, r.top), ri = Math.min(innerWidth, r.right), b = Math.min(innerHeight, r.bottom); return { x: Math.round((l + ri) / 2), y: Math.round((t + b) / 2), seen: ri - l >= 4 && b - t >= 4 }; };
  function describeHit(el) {
    if (!el) return null;
    if (host && el === host) return { own: true, role: "mo", name: "", labels: [], kind: "button" };
    if (/^(IFRAME|FRAME)$/.test(el.tagName)) return { kind: "frame", role: "frame", name: "", labels: [], rect: rectOf(el) };
    if (/^(OBJECT|EMBED)$/.test(el.tagName)) return { kind: "frame", role: "frame", name: "", labels: [] };
    const owner = ownerOf(el);
    return describe(owner || el);
  }
  /**
   * What a click at this point would reach. With `ref`, `aimed` says in the same breath what the element aimed at is
   * called now, or null when another one took its place: nothing can change between the two answers.
   */
  function hit(x, y, ref = null) {
    const at = deepAt(x, y); const said = describeHit(at);
    if (ref === null || !said) return said;
    const el = byRef(ref);
    return { ...said, aimed: el && at && (at === el || within(at, el) || ownerOf(at) === el) ? { role: roleOf(el), name: nameOf(el), row: rowOf(el) } : null };
  }
  const focused = () => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; return el; };
  function* everything(root) { for (const el of root.querySelectorAll("*")) { yield el; if (el.shadowRoot) yield* everything(el.shadowRoot); } }

  function survey(max) {
    const out = []; const seen = new Set(); const rows = new Map(); let sensitive = false;
    for (const [n, r] of refs) if (!r.deref()?.isConnected) refs.delete(n);
    told = false; watch(document);
    for (const el of everything(document)) {
      if (el.shadowRoot) watch(el.shadowRoot);
      if (!el.matches(SEL)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || cs.pointerEvents === "none" || Number(cs.opacity) === 0) continue;
      const tag = el.tagName.toLowerCase(); const kind = kindOf(el); const secret = secretOf(el, kind);
      if (secret || (/^(input|textarea)$/.test(tag) && mask(el.value) !== String(el.value ?? ""))) sensitive = true;
      if (out.length >= max) continue;
      const x = Math.round(Math.min(innerWidth - 2, Math.max(2, r.left + r.width / 2))); const y = Math.round(Math.min(innerHeight - 2, Math.max(2, r.top + r.height / 2)));
      const top = deepAt(x, y);
      if (top && top !== el && !within(top, el) && !within(el, top)) continue; // covered by something else
      const role = secret ? "input:password" : roleOf(el);
      const name = nameOf(el);
      const value = secret ? "" : clean(/^(input|textarea|select)$/.test(tag) && !isButtonInput(el) ? (tag === "select" ? el.selectedOptions[0]?.text : /^(checkbox|radio)$/.test(el.type) ? (el.checked ? "coché" : "non coché") : el.value) : el.getAttribute("aria-checked") || el.getAttribute("aria-selected") || "");
      const key = `${role}|${name}|${x}|${y}`;
      if (seen.has(key) || (!name && !value && !role.startsWith("input") && tag !== "textarea")) continue;
      seen.add(key);
      const row = rowOf(el, rows);
      out.push({ ref: refOf(el), role, name, ...(row ? { row } : {}), ...(value ? { value } : {}), ...(el.disabled || el.getAttribute("aria-disabled") === "true" ? { disabled: true } : {}), x, y });
    }
    const text = String(document.body?.innerText || "").replace(/\s+/g, " ").trim(); const body = mask(text);
    // A key or a token anywhere on the page: the picture stays here as well.
    if (body !== text || out.some((e) => [e.name, e.value, e.row].some((t) => t && t.includes("[masqué]")))) sensitive = true;
    return { elements: out, sensitive, title: clean(document.title), body: body.slice(0, 1200), w: innerWidth, h: innerHeight, scrollY: Math.round(scrollY), height: Math.round(document.documentElement.scrollHeight) };
  }

  /** The element of the last relevé, found again now: brought into view, described afresh. */
  function locate(ref) {
    const el = byRef(ref);
    if (!el) return { gone: true };
    if (!centre(el).seen) el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const c = centre(el);
    if (!c.seen) return { gone: true };
    const d = describe(el);
    return { x: c.x, y: c.y, el: d.secret ? { ...d, role: "input:password" } : d };
  }
  /** Is it really this element that a click at this point would reach? */
  function reaches(ref, x, y) { const el = byRef(ref); const hit = deepAt(x, y); return !!el && !!hit && (hit === el || within(hit, el) || ownerOf(hit) === el); }
  function focusInfo() {
    const el = focused();
    if (!el || el === document.body || el === document.documentElement) return { kind: "none", role: "page", name: "", labels: [] };
    // Its number: two fields of the same name are not the same one.
    return { ...describeHit(el), ref: refOf(el) };
  }
  function focusRef(ref) { const el = byRef(ref); if (el) el.focus({ preventScroll: false }); return !!el && focused() === el; }
  /** Before the text is inserted: everything selected (it will be replaced), or the cursor at the end. */
  function prepare(replace) {
    const el = focused(); if (!el) return false;
    if (el.isContentEditable) { const s = getSelection(); const r = document.createRange(); r.selectNodeContents(el); if (!replace) r.collapse(false); s.removeAllRanges(); s.addRange(r); return true; }
    try { if (replace) el.select(); else el.setSelectionRange(el.value.length, el.value.length); } catch { /* number, date: the cursor stays where it is */ if (replace) { try { el.select(); } catch { /* none */ } } }
    return true;
  }
  /** A native list: its popup is not part of the page, the option is chosen by its text. */
  function choose(text) {
    const el = focused(); if (!el || el.tagName !== "SELECT") return { ok: false };
    const want = fold(text); const opts = Array.from(el.options).filter((o) => !o.disabled);
    const hit = opts.find((o) => fold(o.text) === want) || (() => { const p = opts.filter((o) => fold(o.text).includes(want)); return p.length === 1 ? p[0] : null; })();
    if (!hit) return { ok: false, options: opts.slice(0, 30).map((o) => clean(o.text, 60)) };
    return { ok: true, text: clean(hit.text), index: hit.index };
  }
  /** `text` = the option that was judged: a list written again meanwhile has another one at this place, it is not chosen. */
  function setOption(index, text, ref) { const el = focused(); const o = el?.tagName === "SELECT" ? el.options[index] : null; if (!o || o.disabled || clean(o.text) !== text || (ref && byRef(ref) !== el)) return false; el.selectedIndex = index; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; }
  /** The value the field shows now: what « c'est fait » is checked against. A secret one is never told. */
  function valueOf(ref) {
    const el = ref === null ? focused() : byRef(ref); if (!el) return null;
    if (secretOf(el, kindOf(el))) return null;
    return clean(el.tagName === "SELECT" ? el.selectedOptions[0]?.text : el.isContentEditable ? el.innerText : el.value, 400);
  }

  // ── Does the page react? ───────────────────────────────────────────────────────────────────────────
  // After an action the driver looks at these instead of sleeping (reaction.mjs): what changed in the document,
  // a resource that just came in (that it came, never which), and whether something new says « loading ».
  let changes = 0; let lastChange = 0; let busyBefore = 0; let told = true; let eye = null; const watched = new WeakSet();
  const changed = () => { changes++; lastChange = Date.now(); if (!told && hears) { told = true; signal({ k: "c" }); } };
  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    if (!eye) {
      eye = new MutationObserver(changed);
      try { new PerformanceObserver((l) => { if (l.getEntries().some((e) => /^(xmlhttprequest|fetch|script|css|iframe)$/.test(e.initiatorType))) changed(); }).observe({ type: "resource" }); } catch { /* the document alone, then */ }
      for (const t of ["input", "change", "scroll", "toggle"]) addEventListener(t, changed, { capture: true, passive: true });
    }
    eye.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  const busy = () => { let n = 0; for (const el of document.querySelectorAll("[aria-busy=true],[role=progressbar]")) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight) n++; } return n; };
  /** Just before an action. */
  function mark() { watch(document); changes = 0; busyBefore = busy(); return true; }
  const sample = () => (watch(document), { changes, idle: changes ? Date.now() - lastChange : 0, busy: busy() > busyBefore });

  // ── What the person sees: the frame and the pill (top page only) ───────────────────────────────────
  // In the middle of the bottom edge: the platforms keep « Publier » in the right corner, it must stay in reach.
  const signal = (data) => { try { globalThis[cfg.binding]?.(JSON.stringify(data)); } catch { /* the sharing is over */ } };
  const CSS = `:host{all:initial}*{box-sizing:border-box;font:500 12px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif}
.edge{position:fixed;inset:0;border:3px solid #7043F5;pointer-events:none}.edge.wait{border-color:#f59e0b}
.mark{position:fixed;border:3px solid #f59e0b;border-radius:8px;box-shadow:0 0 0 4px rgba(245,158,11,.3);pointer-events:none;display:none}
.pill{position:fixed;left:50%;transform:translateX(-50%);bottom:14px;width:max-content;max-width:min(460px,calc(100vw - 24px));display:flex;align-items:center;gap:8px;padding:8px 10px 8px 12px;border-radius:14px;background:#17141f;color:#f4f2fb;box-shadow:0 10px 34px rgba(0,0,0,.4);pointer-events:auto;cursor:grab;user-select:none}
.dot{width:8px;height:8px;border-radius:50%;background:#8b5cf6;flex:none}.wait .dot{background:#f59e0b}.txt{flex:1 1 auto;min-width:0}
button{all:unset;flex:none;cursor:pointer;padding:4px 10px;border-radius:999px;background:#2b2638;color:#f4f2fb;font:600 12px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif}button:hover{background:#3a334c}button:focus-visible{outline:2px solid #b79dff}.stop:hover{background:#b4233a}`;
  function build() {
    host = document.createElement("mo-partage");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;width:0!important;height:0!important;z-index:2147483647!important;display:block!important;pointer-events:none!important";
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet];
    const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
    const edge = make("div", "edge"), mark = make("div", "mark"), pill = make("div", "pill"), dot = make("i", "dot"), txt = make("span", "txt"), hand = make("button", "hand", "Pause"), stop = make("button", "stop", "Arrêter");
    pill.setAttribute("role", "status"); hand.type = "button"; stop.type = "button";
    pill.append(dot, txt, hand, stop); root.append(edge, mark, pill);
    const press = (what) => (e) => { e.stopPropagation(); if (e.isTrusted && live) signal({ k: "b", b: what() }); };
    hand.addEventListener("click", press(() => (ui.state.human ? "resume" : "pause"))); stop.addEventListener("click", press(() => "stop"));
    let from = null;
    pill.addEventListener("pointerdown", (e) => { if (e.target.tagName === "BUTTON") return; const r = pill.getBoundingClientRect(); from = { dx: e.clientX - r.left, dy: e.clientY - r.top }; pill.setPointerCapture(e.pointerId); });
    pill.addEventListener("pointermove", (e) => { if (!from) return; pill.style.transform = "none"; pill.style.bottom = "auto"; pill.style.left = `${Math.max(4, Math.min(innerWidth - pill.offsetWidth - 4, e.clientX - from.dx))}px`; pill.style.top = `${Math.max(4, Math.min(innerHeight - pill.offsetHeight - 4, e.clientY - from.dy))}px`; });
    pill.addEventListener("pointerup", () => { from = null; });
    ui = { root, edge, mark, pill, txt, hand, state: {} };
  }
  const unmark = () => { if (ui) ui.mark.style.display = "none"; };
  /** The frame and the pill wait for the body: placed sooner, they would be in the way of the page being written. */
  function show() { if (!host || host.isConnected) return; if (document.body) document.documentElement.appendChild(host); else document.addEventListener("DOMContentLoaded", show, { once: true }); }
  function paint(s) {
    live = true; lastBeat = Date.now();
    if (!host) build();
    show();
    ui.state = s;
    ui.txt.textContent = s.text; ui.hand.textContent = s.human ? "Rendre la main à Mo" : s.working ? "Je prends la main" : "Pause";
    ui.edge.className = s.human || s.yours ? "edge wait" : "edge"; ui.pill.className = s.human || s.yours ? "pill wait" : "pill";
    if (s.mark) { const m = ui.mark.style; markedAt = Date.now(); m.left = `${s.mark.x - 5}px`; m.top = `${s.mark.y - 5}px`; m.width = `${s.mark.w + 10}px`; m.height = `${s.mark.h + 10}px`; m.display = "block"; }
    else if (!s.yours) unmark();
    return true;
  }
  function beat() { lastBeat = Date.now(); if (live) show(); return { title: clean(document.title, 120), w: innerWidth, h: innerHeight, dpr: devicePixelRatio }; }
  /** Is the page on the list? Said as soon as it exists, then at each beat. → what is now true: Mo acts only after a « true ». */
  function listen(on) {
    live = true; lastBeat = Date.now(); hears = on === true;
    const kept = early; early = [];
    if (hears) for (const m of kept) signal(m);
    return hears;
  }
  function stop(end = true) { live = false; hears = end ? false : null; early = []; host?.remove(); host = null; ui = null; refs = new Map(); return true; }
  // The sharing can be cut from outside (Chrome's own banner): without a beat, the frame and the pill go by themselves — their absence proves the end.
  setInterval(() => { if (live && Date.now() - lastBeat > 7000) stop(false); }, 1500);
  const rectOfRef = (ref) => { const el = byRef(ref); return el ? rectOf(el) : null; };

  // ── The person's hand ──────────────────────────────────────────────────────────────────────────────
  const onPill = (e) => !!host && e.composedPath().includes(host);
  const person = (m) => { if (hears) signal(m); else if (hears === null && early.length < 4) early.push(m); };
  const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Dead"]);
  addEventListener("pointerdown", (e) => { if (!e.isTrusted || onPill(e)) return; unmark(); person({ k: "p", x: Math.round(e.clientX), y: Math.round(e.clientY) }); }, true);
  addEventListener("keydown", (e) => { if (!e.isTrusted || MODIFIERS.has(e.key) || onPill(e)) return; person({ k: "k", key: NAMED.has(e.key) ? e.key : "" }); }, true);
  for (const t of ["paste", "drop"]) addEventListener(t, (e) => { if (e.isTrusted) person({ k: "k", key: "" }); }, true);
  addEventListener("scroll", () => { if (Date.now() - markedAt > 600) unmark(); }, { capture: true, passive: true });

  globalThis.__mo = { survey, locate, reaches, hit, focusInfo, focusRef, prepare, choose, setOption, valueOf, mark, sample, paint, listen, beat, stop, rectOfRef };
  signal({ k: "h" }); // « I am here »: the answer is listen(…)
  return true;
}
