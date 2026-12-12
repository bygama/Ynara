// Arranque. La cabecera y el campo inferior se construyen una sola vez y no se
// vuelven a tocar: al navegar solo entra el contenido.

import { app } from "./app.js";
import { state, update, subscribe, applyPrefs, setMode } from "./state.js";
import { MODES, MODE } from "./data.js";
import { initField, refreshField, setView, relayout } from "./field.js";
import { hoyView, agendaView, memoriaView, tuView, dia, rise } from "./views.js";
import { reducedMotion } from "./state.js";
import { chatView } from "./chat.js";
import { openVoice, voiceSupport } from "./voice.js";
import { openPalette } from "./palette.js";
import { h, icon, logo, sheet, diamond, stackCards, fanCards, cornerChips, waves } from "./ui.js";
import { initPress } from "./micro.js";

const root = document.getElementById("app");
const html = document.documentElement;
const NAV = [["hoy", "Hoy"], ["chat", "Chat"], ["agenda", "Agenda"], ["memoria", "Memoria"]];
const ROUTES = ["hoy", "chat", "agenda", "memoria", "tu"];

function route() {
  const [, name = "hoy", arg] = location.hash.split("/");
  return { name: ROUTES.includes(name) ? name : "hoy", arg };
}

const modeOption = (m, pressed, onClick) => h("button", { class: "opt", "aria-pressed": String(pressed), onClick },
  h("span", { class: "dia", style: { "--c": `var(--m-${m.id})` } }), h("span", null, h("b", null, m.label), h("span", null, m.desc)), h("span", { class: "check" }, icon("check")));

const ICON = { hoy: "foco", chat: "dialogo", agenda: "agenda", memoria: "memoria" };
const desktop = () => matchMedia("(min-width: 900px)").matches;
/** El marco de paneles: riel + panel principal desde 900 px; columna derecha desde 1320 px. */
const framed = () => matchMedia("(min-width: 900px)").matches;
/* Ganchos para las secciones: html.framed (≥ 900 px, hay marco y rincón) y
   html.has-side (≥ 1320 px, hay pila y abanico). Se recalculan al cambiar el
   ancho (matchMedia y, de respaldo, resize). */
function layoutFlags() {
  document.documentElement.classList.toggle("framed", framed());
  document.documentElement.classList.toggle("has-side", matchMedia("(min-width: 1320px)").matches);
}
layoutFlags();
for (const q of ["(min-width: 900px)", "(min-width: 1320px)"]) matchMedia(q).addEventListener("change", layoutFlags);
let flagRaf = 0;
addEventListener("resize", () => { cancelAnimationFrame(flagRaf); flagRaf = requestAnimationFrame(layoutFlags); }, { passive: true });

/* ── Auto o a mano ──
   «Auto» deja que Ynara elija el modo según lo que le pidas. Elegir un modo lo fija:
   en una charla con mensajes queda en chat.modeLock (lo respeta convo.js); afuera,
   en settings.modeAuto = false. Elegir «Auto» vuelve a dejarlo libre. */
const chatNow = () => (location.hash.startsWith("#/chat") ? state.chats.find((c) => c.id === state.activeChat && c.messages?.length) : null);
const isAuto = () => { const c = chatNow(); return c ? !c.modeLock : state.settings.modeAuto !== false; };
function pickAuto() {
  update((s) => { s.settings.modeAuto = true; const c = s.chats.find((x) => x.id === s.activeChat); if (c) c.modeLock = null; }, { silent: true });
  paintMode();
}
function pickMode(id) {
  const c = chatNow();
  update((s) => { s.settings.modeAuto = false; if (c) { const x = s.chats.find((y) => y.id === c.id); if (x) x.modeLock = id; } }, { silent: true });
  if (state.mode === id) paintMode(); else setMode(id);
}
const AUTO = { id: "auto", label: "Auto", desc: "Ynara elige según lo que le pidas" };

/** Selector de modo, pegado al campo de escritura. En escritorio es un menú que
    nace del botón; en móvil, una bandeja que sube desde abajo. Arriba va «Auto». */
function modeMenu(anchor) {
  const auto = isAuto();
  if (!desktop()) {
    sheet({ title: "¿Cómo te acompaño?",
      body: (close) => [
        h("div", { class: "opts" },
          h("button", { class: "opt", "aria-pressed": String(auto), onClick: () => { pickAuto(); close(); } },
            h("span", { class: "dia", style: { "--c": "var(--mode-vis)" } }), h("span", null, h("b", null, AUTO.label), h("span", null, `${AUTO.desc}. Ahora: ${MODE[state.mode].label}.`)), h("span", { class: "check" }, icon("check"))),
          MODES.map((m) => modeOption(m, !auto && state.mode === m.id, () => { pickMode(m.id); close(); })))] });
    return;
  }
  if (document.querySelector(".menu")) return;
  const items = [
    h("button", { type: "button", role: "menuitemradio", "aria-checked": String(auto), onClick: () => { close(); pickAuto(); } },
      h("span", { class: "dot dot-auto" }), h("span", null, h("b", null, AUTO.label), h("span", null, AUTO.desc))),
    ...MODES.map((m) => h("button", { type: "button", role: "menuitemradio", "aria-checked": String(!auto && state.mode === m.id), onClick: () => { close(); pickMode(m.id); } },
      h("span", { class: "dot", style: { background: `var(--m-${m.id})` } }), h("span", null, h("b", null, m.label), h("span", null, m.desc)))),
  ];
  const menu = h("div", { class: "menu", role: "menu", "aria-label": "Modo" }, items);
  function close() { menu.remove(); removeEventListener("pointerdown", out, true); removeEventListener("keydown", key, true); anchor.setAttribute("aria-expanded", "false"); }
  const out = (e) => { if (!menu.contains(e.target)) { close(); if (anchor.contains(e.target)) e.stopPropagation(); } };
  const key = (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); close(); anchor.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  };
  anchor.after(menu);
  anchor.setAttribute("aria-expanded", "true");
  addEventListener("pointerdown", out, true); addEventListener("keydown", key, true);
  (items.find((x) => x.getAttribute("aria-checked") === "true") || items[0]).focus();
}

/** El selector de modo: vive en cada campo de escritura (el fijo y el del chat). */
function modePick() {
  const b = h("button", { type: "button", class: "mode-pick", "aria-haspopup": "menu", "aria-expanded": "false", onClick: () => modeMenu(b) },
    h("span", { class: "dot" }), h("span", { class: "mode-name" }), icon("chevron", 14));
  return b;
}
function paintMode() {
  const auto = isAuto(), label = MODE[state.mode].label;
  for (const b of document.querySelectorAll(".mode-pick")) {
    b.querySelector(".mode-name").textContent = auto ? `Auto · ${label}` : label;
    b.classList.toggle("is-auto", auto);
    b.setAttribute("aria-label", auto ? `Modo automático, ahora ${label}. Cambiar` : `Modo ${label}, elegido por vos. Cambiar`);
  }
}
// Cuando cambia el modo (lo elijas vos o lo cambie Ynara), una onda del color nuevo sale del selector.
addEventListener("ynara:modo", () => { paintMode(); shell?.ripple(); });

/* ───────── Estructura fija ─────────
   Escritorio: barra lateral de aplicación y campo de escritura siempre a mano.
   Móvil: cabecera mínima y barra inferior con el diamante al centro; al tocarlo,
   la barra se convierte en el campo de escritura. */
let shell = null;
function buildShell() {
  const link = (id, label) => h("a", { href: `#/${id}`, dataset: { id } }, icon(ICON[id]), h("span", null, label));

  // Escritorio (≥ 900 px): riel de íconos. Arriba la insignia; en la píldora, las
  // secciones; abajo ajustes (Tú) y el avatar.
  const railLink = (id, label, ico, cls) => h("a", { class: cls, href: `#/${id}`, dataset: { id }, "aria-label": label, title: label }, icon(ico));
  const railLinks = NAV.map(([id, label]) => railLink(id, label, ICON[id]));
  const meAv = h("a", { class: "avatar rail-me", href: "#/tu", dataset: { id: "tu" }, "aria-label": "Tú: cuenta y ajustes", title: "Tú: cuenta y ajustes" });
  const railFind = h("button", { type: "button", class: "rail-find", "aria-label": "Buscar (Ctrl K)", title: "Buscar", onClick: () => openPalette() }, icon("buscar"));
  const railNav = h("nav", { class: "rail-nav", "aria-label": "Principal" }, h("i", { class: "rail-ind", "aria-hidden": "true" }), railLinks, h("span", { class: "rail-gap" }), railFind);
  const brand = h("a", { class: "badge", href: "#/hoy", "aria-label": "Ynara, ir a Hoy" }, logo(26, "mono"));
  // La píldora mide lo que sus íconos; el avatar (Tú) queda al pie del riel.
  const rail = h("aside", { class: "rail" }, brand, railNav, meAv);

  // Móvil
  const topBrand = h("a", { class: "brand", href: "#/hoy", "aria-label": "Ynara, ir a Hoy" }, logo(24), h("span", null, "Ynara"));
  const topAv = h("a", { class: "avatar", href: "#/tu", "aria-label": "Tú" });
  // Buscar en móvil: abre la paleta (ir a, acciones, la demo guiada de voz, la memoria).
  const topFind = h("button", { type: "button", class: "icon-btn top-find", "aria-label": "Buscar y atajos", onClick: () => openPalette() }, icon("buscar"));
  const top = h("header", { class: "top" }, topBrand, h("div", { class: "top-end" }, topFind, topAv));
  const tabLinks = NAV.map(([id, label]) => link(id, label));
  // El diamante del centro respira en reposo; al tocarlo abre la voz, como la muesca
  // en escritorio (escribir queda en Chat y en el teclado de la voz).
  const askBtn = h("button", { type: "button", class: "ask-btn", "aria-label": "Hablar con Ynara", title: "Hablar con Ynara" }, diamond({ size: 38 }));
  // Marcador de la pestaña activa: uno solo, se desliza con resorte (columna en --tab).
  const tabInd = h("i", { class: "tab-ind", "aria-hidden": "true" });
  const tabbar = h("nav", { class: "tabbar", "aria-label": "Principal" }, tabInd, tabLinks[0], tabLinks[1], askBtn, tabLinks[2], tabLinks[3]);

  const main = h("main", { id: "main", tabindex: "-1" });

  // Campo de escritura: modo, texto, enviar y voz.
  const modeChip = modePick();
  const input = h("input", { type: "text", placeholder: "Decile algo a Ynara…", "aria-label": "Decile algo a Ynara", autocomplete: "off", enterkeyhint: "send" });
  const dock = h("form", { class: "dock", onSubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (!v) return; input.value = ""; dock.classList.remove("has-text"); bar.classList.remove("asking"); app.pending = v; app.go("#/chat/nuevo"); } },
    modeChip, input,
    h("button", { type: "submit", class: "send", "aria-label": "Enviar" }, icon("flecha", 18)),
    h("button", { type: "button", class: "talk", "aria-label": "Hablar con Ynara", onClick: () => openVoice() }, dia()));
  input.addEventListener("input", () => dock.classList.toggle("has-text", !!input.value.trim()));
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") input.blur(); });
  const bar = h("div", { class: "bar" }, tabbar, dock);

  // Móvil: el diamante abre el campo; si queda vacío y pierde el foco, vuelve la barra.
  askBtn.addEventListener("click", () => { bar.classList.remove("asking"); openVoice(); });
  dock.addEventListener("focusout", () => setTimeout(() => {
    if (!dock.contains(document.activeElement) && !input.value.trim() && !document.querySelector("dialog[open]")) bar.classList.remove("asking");
  }, 60));

  // Imán: el diamante de voz se acerca al puntero cuando pasa cerca. Es el único elemento que lo hace.
  const talk = dock.lastChild;
  let magRaf = 0, px = 0, py = 0;
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || reducedMotion() || magRaf) return;
    px = e.clientX; py = e.clientY;
    magRaf = requestAnimationFrame(() => {
      magRaf = 0;
      if (!talk.offsetParent) return;                       // oculto (en el marco la voz va en la muesca)
      const r = talk.getBoundingClientRect(), dx = px - (r.left + r.width / 2), dy = py - (r.top + r.height / 2);
      const near = Math.hypot(dx, dy) < 90;
      talk.style.setProperty("--mx", near ? `${(dx * 0.22).toFixed(1)}px` : "0px");
      talk.style.setProperty("--my", near ? `${(dy * 0.22).toFixed(1)}px` : "0px");
    });
  }, { passive: true });

  // La muesca: el diamante de Ynara en un mordisco del borde del panel. Sigue a la
  // sección activa (a la altura de su ícono) y abre la voz.
  const notchBtn = h("button", { type: "button", class: "notch-btn", "aria-label": "Hablar con Ynara", title: "Hablar con Ynara", onClick: () => openVoice() }, diamond({ size: 40 }));
  // El mordisco es una sola curva suave (sin esquinas donde corta el borde), del color
  // del canal; el botón del diamante es del mismo material que el panel.
  const bite = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  bite.setAttribute("class", "notch-bite"); bite.setAttribute("viewBox", "-34 -56 70 112"); bite.setAttribute("aria-hidden", "true");
  bite.innerHTML = '<path d="M-20 -56 C-20 -42 -19 -32 -8 -32 A33 33 0 1 1 -8 32 C-19 32 -20 42 -20 56 L-34 56 L-34 -56 Z"/>';
  const notch = h("div", { class: "notch" }, bite, notchBtn);
  // El rincón: el ángulo inferior derecho del panel se recorta y aloja un panel chico.
  const cornerIn = h("div", { class: "corner-in" });
  const corner = h("div", { class: "corner" }, cornerIn);
  // Velo al pie del panel: lo que scrollea se desenfoca y se desvanece al pasar por
  // debajo del campo flotante (la misma pieza, .fade-floor, sirve para el compositor del chat).
  const floor = h("i", { class: "fade-floor panel-floor", "aria-hidden": "true" });
  const panel = h("div", { class: "panel" }, main, floor, bar, corner);
  // Columna derecha (≥ 1320 px): búsqueda, pila y abanico.
  const sideFind = h("button", { type: "button", class: "side-find", onClick: () => openPalette() }, icon("buscar", 18), h("span", null, "Buscar…"), h("kbd", null, "Ctrl K"));
  const stackSlot = h("div", { class: "stack-slot" }), fanSlot = h("div", { class: "fan-slot" });
  const side = h("aside", { class: "side", "aria-label": "Atajos" }, sideFind, stackSlot, fanSlot);
  const frame = h("div", { class: "frame" }, rail, top, panel, notch, side);

  root.replaceChildren(frame);
  relayout();
  // El rincón mide lo que trae: su alto real queda en --corner-h (lo usan el recorte y el aire de abajo).
  if (window.ResizeObserver) new ResizeObserver(() => { const hh = cornerIn.offsetHeight; if (hh) panel.style.setProperty("--corner-h", `${hh}px`); }).observe(cornerIn);

  /* Huecos: la vista los llena en su render (app.slots.*). Lo que no llena queda
     con el ejemplo neutro. Un spec igual al anterior no se reconstruye. */
  const slotEls = { corner: cornerIn, stack: stackSlot, fan: fanSlot };
  const sig = {};
  let touched = new Set();
  const build = { corner: cornerChips, stack: stackCards, fan: fanCards };
  const fill = (name, spec) => {
    touched.add(name);
    const el = slotEls[name];
    if (name === "corner") panel.classList.toggle("no-corner", spec === null);
    el.classList.toggle("is-empty", spec === null);
    if (spec === null) { sig[name] = "null"; el.replaceChildren(); return; }
    const isNode = spec instanceof Node;
    const key = isNode ? null : JSON.stringify(spec);
    if (key && key === sig[name]) return;
    sig[name] = key;
    el.replaceChildren(isNode ? spec : build[name](spec));
  };
  app.slots.corner = (spec) => fill("corner", spec);
  app.slots.stack = (spec) => fill("stack", spec);
  app.slots.fan = (spec) => fill("fan", spec);

  let current = "";
  const COL = { hoy: 0, chat: 1, agenda: 3, memoria: 4 };
  // La muesca se ubica a la altura del ícono activo, dentro del tramo recto del borde.
  const placeNotch = (name) => {
    if (!framed()) return;
    const ico = [...railLinks, meAv].find((l) => l.dataset.id === name) || railLinks[0];
    const f = frame.getBoundingClientRect(), p = panel.getBoundingClientRect(), r = ico.getBoundingClientRect();
    const R = parseFloat(getComputedStyle(frame).getPropertyValue("--panel-r")) || 28;
    const dockEl = panel.querySelector(".dock");
    const floor = dockEl && getComputedStyle(dockEl).visibility !== "hidden" ? dockEl.getBoundingClientRect().top - 40 : p.bottom - R - 30;
    const y = Math.max(p.top + R + 30, Math.min(p.bottom - R - 30, floor, r.top + r.height / 2));
    frame.style.setProperty("--notch-x", `${Math.round(p.left - f.left)}px`);
    frame.style.setProperty("--notch-y", `${Math.round(y - f.top)}px`);
  };
  const place = (name) => {
    for (const l of [...railLinks, ...tabLinks]) l.dataset.id === name ? l.setAttribute("aria-current", "page") : l.removeAttribute("aria-current");
    const a = railLinks.find((l) => l.dataset.id === name);
    const has = name in COL;
    // Tú no está en la barra: el marcador se funde en su lugar y ninguna pestaña queda
    // marcada. Al volver reaparece directo en su columna (sin deslizar desde la vieja).
    const back = has && tabbar.classList.contains("no-tab");
    if (back) { tabbar.classList.add("jump"); railNav.classList.add("jump"); }
    railNav.style.setProperty("--o", a ? 1 : 0);
    if (a) railNav.style.setProperty("--y", `${a.offsetTop}px`);
    placeNotch(name);
    if (has) tabbar.style.setProperty("--tab", COL[name]);
    tabbar.classList.toggle("no-tab", !has);
    if (back) {
      void tabInd.offsetWidth; void railNav.offsetWidth;
      requestAnimationFrame(() => { tabbar.classList.remove("jump"); railNav.classList.remove("jump"); });
    }
  };
  // Sin deslizar en la primera ubicación: el resorte es para los cambios.
  requestAnimationFrame(() => requestAnimationFrame(() => { tabbar.classList.add("ready"); railNav.classList.add("ready"); frame.classList.add("ready"); }));
  // Ganchos para las secciones: html.framed (≥ 900 px, hay marco y rincón) y
  // html.has-side (≥ 1320 px, hay pila y abanico). Sirven para no repetir un dato.
  // Al cruzar 900 px el marco aparece o se va: se reubica sin deslizar.
  matchMedia("(min-width: 900px)").addEventListener("change", () => { frame.classList.remove("ready"); place(current); requestAnimationFrame(() => requestAnimationFrame(() => frame.classList.add("ready"))); });
  let placeRaf = 0;
  addEventListener("resize", () => { cancelAnimationFrame(placeRaf); placeRaf = requestAnimationFrame(() => place(current)); });
  document.fonts?.ready.then(() => place(current));
  return {
    main,
    /** Lo que scrollea: el panel en el marco (≥ 900 px), el documento en móvil. */
    scroller: () => (framed() ? main : document.scrollingElement),
    beginSlots() { touched = new Set(); },
    endSlots(name, changed) { for (const k of Object.keys(slotEls)) if (!touched.has(k) && (changed || sig[k] === undefined)) fill(k, DEFAULT_SLOTS[k](name)); },
    relogo() { topBrand.firstChild.replaceWith(logo(24)); },
    /** Al cambiar de modo, una onda del color nuevo sale de donde se eligió. */
    ripple() {
      if (reducedMotion()) return;
      const dot = [...document.querySelectorAll(".mode-pick .dot")].find((d) => d.getClientRects().length && getComputedStyle(d).visibility !== "hidden");
      const r = (dot || askBtn).getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const el = h("i", { class: "ripple", "aria-hidden": "true", style: { left: `${x}px`, top: `${y}px` } });
      document.body.append(el);
      el.addEventListener("animationend", () => el.remove());
    },
    sync(r) {
      current = r.name; place(r.name);
      for (const el of [meAv, topAv]) r.name === "tu" ? el.setAttribute("aria-current", "page") : el.removeAttribute("aria-current");
      const initial = state.user.name.trim().charAt(0).toUpperCase();
      for (const av of [meAv, topAv]) initial ? av.replaceChildren(initial) : av.replaceChildren(icon("persona", 18));
      paintMode();
      if (!dock.contains(document.activeElement)) bar.classList.remove("asking");
      html.classList.toggle("route-chat", r.name === "chat");
    },
  };
}

/* ───────── Huecos: ejemplo neutro ─────────
   Lo que se ve si una sección todavía no llenó su rincón, su pila o su abanico. */
const DEFAULT_SLOTS = {
  // En Chat el compositor ocupa el ancho del panel: sin rincón hasta que la sección decida.
  corner: (name) => (name === "chat" ? null : { title: "Pedile a Ynara", chips: [
    { label: "Mi día", onClick: () => app.go("#/hoy") },
    { label: "Mañana", onClick: () => { const d = new Date(); d.setDate(d.getDate() + 1); app.go(`#/agenda/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`); } },
    { label: "Recordame algo", onClick: () => { app.pending = "Recordame algo"; app.go("#/chat/nuevo"); } },
    { label: "Hablar", primary: true, onClick: () => openVoice() },
    { label: "Buscar", onClick: () => openPalette() },
    { label: "Memoria", onClick: () => app.go("#/memoria") },
    { label: "Nueva charla", onClick: () => app.go("#/chat/nuevo") },
    { label: "Ajustes", onClick: () => app.go("#/tu") },
  ] }),
  stack: () => ({ key: "ejemplo", label: "Para empezar", cards: [
    { id: "voz", meta: "Ynara", title: "Hablá conmigo", sub: "Tocá el diamante y decime qué necesitás.", onClick: () => openVoice() },
    { id: "agenda", meta: "Agenda", title: "Tu semana", sub: "Lo que viene, en orden.", onClick: () => app.go("#/agenda") },
    { id: "memoria", meta: "Memoria", title: "Lo que sé de vos", sub: "Tus recuerdos, conectados.", onClick: () => app.go("#/memoria") },
  ] }),
  // En Tú: lo que Ynara guarda de vos, con un toque a cada lugar (nada que reemplace un ajuste).
  fan: (name) => name === "tu" ? { title: "Lo que guardo", cards: [
    { title: `${state.events.filter((e) => e.start >= Date.now()).length} eventos por venir`, sub: "Ver la agenda", onClick: () => app.go("#/agenda") },
    { title: `${state.chats.filter((c) => c.messages?.length).length} charlas`, sub: "Ver el chat", onClick: () => app.go("#/chat") },
    { title: `${state.memories.length} recuerdos`, sub: "Ver la memoria", onClick: () => app.go("#/memoria") },
  ] } : ({ title: "Atajos", action: { label: "Nueva conversación", icon: "mas", onClick: () => app.go("#/chat/nuevo") }, cards: [
    { title: "Hoy", onClick: () => app.go("#/hoy") },
    { title: "Agenda", onClick: () => app.go("#/agenda") },
    { title: "Memoria", onClick: () => app.go("#/memoria") },
  ] }),
};

/* ───────── Bienvenida ───────── */
const onb = { step: 0, data: null };
function onboarding() {
  onb.data ||= { name: "", interests: new Set() };
  const data = onb.data;
  const box = h("div", { class: "onb-card stagger" });
  // Sin nombre no se inventa uno: Ynara saluda sin nombre y se lo puede dar en Tú.
  // El primer uso elegido arranca como modo.
  const finish = () => {
    onb.step = 0; onb.data = null;
    const first = MODES.find((m) => data.interests.has(m.id));
    update((s) => { s.user.onboarded = true; s.user.name = data.name.trim(); s.user.interests = [...data.interests]; if (first) s.mode = first.id; });
    location.hash = "#/hoy";
  };
  const go = (n) => { onb.step = n; paint(); };
  const actions = (next, label = "Seguir") => h("div", { class: "onb-actions" },
    onb.step ? h("button", { class: "btn btn-quiet", onClick: () => go(onb.step - 1) }, "Atrás") : h("button", { class: "btn btn-quiet", onClick: finish }, "Saltar"),
    h("button", { class: "btn btn-primary", onClick: next }, label));

  function paint() {
    const step = onb.step;
    const kids = [h("div", { class: "onb-step" }, step ? `${step} de 3` : "Tu compañía cognitiva diaria")];
    if (step === 0) {
      // El titular del póster de la guía: nocturno en Noche, claro en Marfil.
      const night = html.classList.contains("theme-dark");
      kids.push(rise(night ? ["Orden que ", h("em", null, "te acompaña.")] : ["Pensar mejor, ", h("em", null, "recordar siempre.")]),
        h("p", { class: "muted" }, "Ynara es un asistente con memoria. Tu día, tus recuerdos y tu voz, en un solo lugar. Esta es una demo con datos de ejemplo."),
        actions(() => go(1), "Empezar"));
    } else if (step === 1) {
      const input = h("input", { class: "input", placeholder: "Tu nombre", value: data.name, maxlength: 24, "aria-label": "Tu nombre", onInput: (e) => { data.name = e.target.value; }, onKeydown: (e) => { if (e.key === "Enter") go(2); } });
      kids.push(rise("¿Cómo te llamo?"), input, actions(() => go(2)));
      setTimeout(() => input.focus(), 60);
    } else if (step === 2) {
      const opts = h("div", { class: "opts" }, MODES.filter((m) => m.id !== "memoria").map((m) => {
        const b = modeOption(m, data.interests.has(m.id), () => {
          data.interests.has(m.id) ? data.interests.delete(m.id) : data.interests.add(m.id);
          b.setAttribute("aria-pressed", String(data.interests.has(m.id)));
        });
        return b;
      }));
      kids.push(rise("¿Para qué me vas a usar?"), opts, actions(() => go(3)));
    } else {
      kids.push(rise("También podés hablarme."),
        h("p", { class: "muted" }, voiceSupport().stt
          ? "Tocá el diamante en cualquier pantalla. Te pido permiso la primera vez, y lo que digamos queda en el chat."
          : "En este navegador no puedo escucharte, pero podés escribir o ver la demo guiada de voz."),
        h("p", { class: "note" }, "Soy una inteligencia artificial. No soy una persona ni reemplazo a un profesional."),
        actions(finish, "Entrar"));
    }
    box.replaceChildren(...kids);
    poster.classList.toggle("has-opts", step === 2);
  }
  // Póster del territorio: las ondas de la guía detrás, el isotipo y la marca arriba.
  const poster = h("main", { class: "onb poster", id: "main", tabindex: "-1" },
    waves({ cls: "poster-waves" }),
    h("div", { class: "poster-brand" }, h("span", { class: "onb-logo" }, logo(36, "auto")), h("span", null, "Ynara")),
    box);
  paint();
  return poster;
}

/* ───────── Render ───────── */
function focusKey(el) {
  const tag = el.tagName.toLowerCase();
  const label = el.getAttribute("aria-label");
  if (label) return `${tag}[aria-label="${label.replace(/"/g, '\\"')}"]`;
  if (el.dataset.ev) return `${tag}[data-ev="${CSS.escape(el.dataset.ev)}"]`;
  if (el.dataset.mem) return `${tag}[data-mem="${CSS.escape(el.dataset.mem)}"]`;
  return null;
}

let lastRoute = "", lastTheme = "", lastMode = state.mode, enterTimer = 0;
const visited = new Set();
function render() {
  applyPrefs();
  const theme = html.classList.contains("theme-dark") ? "dark" : "light";
  if (theme !== lastTheme) { lastTheme = theme; shell?.relogo(); refreshField(); }   // el logo cambia de variante con el tema
  const r = route();
  if (!state.user.onboarded) { shell = null; lastRoute = ""; html.classList.remove("route-chat"); setView("intro"); root.replaceChildren(onboarding()); return; }
  setView(r.name);
  shell ||= buildShell();
  const changed = r.name !== lastRoute;
  lastRoute = r.name;
  shell.sync(r);

  const view = { hoy: hoyView, agenda: agendaView, memoria: memoriaView, tu: tuView }[r.name];
  const main = shell.main, a = document.activeElement;
  const keep = !changed && a && main.contains(a) ? focusKey(a) : null;
  const sc = shell.scroller(), y = sc.scrollTop;
  main.classList.remove("enter", "enter-quick");
  shell.beginSlots();
  main.replaceChildren(r.name === "chat" ? chatView(r.arg) : view());
  shell.endSlots(r.name, changed);
  if (r.name === "chat") { main.querySelector(".composer")?.prepend(modePick()); paintMode(); }
  if (changed) {
    for (const d of document.querySelectorAll("dialog[open]:not(.voice)")) d.close();
    // La primera visita a cada sección entra con su coreografía; las siguientes, con un fundido.
    void main.offsetWidth; main.classList.add(visited.has(r.name) ? "enter-quick" : "enter");
    visited.add(r.name);
    clearTimeout(enterTimer); enterTimer = setTimeout(() => main.classList.remove("enter"), 1100);
    sc.scrollTop = 0;
  } else {
    sc.scrollTop = y;
    if (keep) { try { main.querySelector(keep)?.focus({ preventScroll: true }); } catch { /* selector no válido */ } }
  }
}

app.rerender = render;
/** Cambia el logo de la cabecera a la variante del tema sin reconstruir la pantalla. */
app.relogo = () => shell?.relogo();
app.openVoice = openVoice;
app.openPalette = openPalette;

subscribe(render);
addEventListener("hashchange", render);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (state.user.onboarded) openPalette(); }
});

// La primera vez que Ynara guarda algo en la sesión, el dato viaja como diamante hasta Memoria.
let flown = false;
addEventListener("ynara:recordado", () => {
  if (flown || reducedMotion()) return;
  flown = true;
  const before = document.querySelectorAll(".act").length;
  let tries = 0;
  const wait = setInterval(() => {
    const cards = document.querySelectorAll(".act"), to = [...document.querySelectorAll('.rail-nav a[data-id="memoria"], .tabbar a[data-id="memoria"]')].find((x) => x.getClientRects().length);
    if (++tries > 20) clearInterval(wait);
    if (cards.length <= before || !to) return;
    clearInterval(wait);
    const a = cards[cards.length - 1].getBoundingClientRect(), b = to.getBoundingClientRect();
    const x = a.left + 30, y = a.top + a.height / 2;
    const d = h("i", { class: "fly", "aria-hidden": "true", style: { left: `${x}px`, top: `${y}px` } });
    document.body.append(d);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      d.style.transform = `translate(${b.left + b.width / 2 - x}px, ${b.top + b.height / 2 - y}px) rotate(225deg) scale(0.5)`;
      d.style.opacity = "0";
    }));
    setTimeout(() => { d.remove(); to.classList.add("bump"); setTimeout(() => to.classList.remove("bump"), 500); }, 720);
  }, 300);
});

initField();
initPress();
render();
