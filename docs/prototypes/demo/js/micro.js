// Microinteracciones: el detalle chico que hace que la interfaz se sienta viva.
//  · split()      titulares que entran palabra por palabra, detrás de una máscara
//  · sfx() / haptic()   sonido y vibración (opcionales)
//  · motion()       los resortes de tokens.css, listos para Web Animations
//  · initPress()    presión táctil en todo lo tocable (scale .97 y vuelta con resorte)
//  · appear() / staggerIn()   aparece desde abajo y escalonado de listas, una vez
//  · pop() / glint()          rebote chico y destello en el color del modo
//  · viewTransition() / vtName()   View Transitions API, sin animar si no existe
// Todo respeta «menos movimiento»: sin animación, el resultado final aparece igual.

import { state, reducedMotion } from "./state.js";
import { h } from "./ui.js";

/* ───────────── Titulares por palabra ─────────────
   split("Buen día, ", ["em", "Mateo."]) → cada palabra sube desde su máscara. */
export function split(...parts) {
  let i = 0;
  const out = [];
  for (const part of parts) {
    const [tag, text] = Array.isArray(part) ? part : [null, part];
    for (const tok of String(text).split(/(\s+)/)) {
      if (!tok) continue;
      if (/^\s+$/.test(tok)) { out.push(" "); continue; }
      const inner = h("span", { style: { "--wi": i++ } }, tag ? h(tag, null, tok) : tok);
      out.push(h("span", { class: "w" }, inner));
    }
  }
  return h("span", { class: "split" }, out);
}

/* ───────────── Sonido y vibración (opcionales) ───────────── */
let ac = null;
export function sfx(kind = "tick") {
  if (!state.settings.sounds) return;
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
    const [f0, f1, dur] = { tick: [1500, 1500, 0.05], ok: [740, 1110, 0.12], undo: [620, 410, 0.12], open: [520, 660, 0.09] }[kind] || [1200, 1200, 0.05];
    o.type = "sine"; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.035, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  } catch { /* sin audio: no pasa nada */ }
}
export const haptic = (ms = 8) => { try { if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; navigator.vibrate?.(ms); } catch { /* no soportado */ } };

/* ───────────── Resortes para Web Animations ─────────────
   motion("smooth") → { duration: 450, easing: "linear(…)" }, leído de tokens.css.
   Nombres: "snappy", "smooth", "gentle", "pop", y "out" (ease-out). */
const motionCache = {};
export function motion(name = "smooth") {
  if (motionCache[name]) return motionCache[name];
  const cs = getComputedStyle(document.documentElement);
  const easing = cs.getPropertyValue(name === "out" ? "--ease-out" : `--spring-${name}`).trim() || "cubic-bezier(0.22, 1, 0.36, 1)";
  const duration = parseFloat(cs.getPropertyValue(name === "out" ? "--d-fade" : `--d-${name}`)) || 300;
  let ok = easing;
  try { document.documentElement.animate([], { duration: 1, easing }).cancel(); } catch { ok = "cubic-bezier(0.22, 1, 0.36, 1)"; }
  return (motionCache[name] = { duration, easing: ok });
}

/* ───────────── Presión táctil ─────────────
   Todo control tocable baja a scale(var(--press-scale, .97)) al apoyar el dedo y
   vuelve con el resorte rápido. Usa la propiedad `scale` (no `transform`), así no
   pisa traslaciones ni rotaciones propias. Se apaga con --press-scale: 1 o con
   data-press="off". Por teclado no se anima. */
const PRESSABLE = 'button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="option"], [role="menuitemradio"]';
export function initPress() {
  let el = null;
  const run = (target, to, spec) => {
    const from = getComputedStyle(target).scale;
    for (const a of target.getAnimations()) if (a.id === "press") a.cancel();
    const a = target.animate({ scale: [from === "none" ? "1" : from, to] }, { ...spec, fill: "forwards" });
    a.id = "press";
    return a;
  };
  const down = (e) => {
    if (e.button !== 0 || reducedMotion()) return;
    const t = e.target instanceof Element ? e.target.closest(PRESSABLE) : null;
    if (!t || t.disabled || t instanceof SVGElement || t.closest('[data-press="off"], dialog.palette')) return;
    const s = parseFloat(getComputedStyle(t).getPropertyValue("--press-scale"));
    const to = Number.isFinite(s) ? s : 0.97;
    if (to >= 1) return;
    el = t;
    run(t, String(to), { duration: 110, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  };
  const up = () => {
    if (!el) return;
    const t = el; el = null;
    const a = run(t, "1", motion("snappy"));
    a.finished.then(() => a.cancel(), () => {});
  };
  addEventListener("pointerdown", down, { passive: true });
  addEventListener("pointerup", up, { passive: true });
  addEventListener("pointercancel", up, { passive: true });
  addEventListener("dragstart", up, { passive: true });
  document.addEventListener("pointerleave", up);
  // iOS: sin un listener táctil, :active no se aplica (lo usa el tilde).
  document.addEventListener("touchstart", () => {}, { passive: true });
}

/* ───────────── Entradas ─────────────
   appear(el, delay?)   aparece desde abajo una vez (para una fila o un mensaje nuevo).
   staggerIn(list, { fade })   los hijos entran escalonados (35 ms, hasta 6) una vez.
   Las dos sacan la clase al terminar, así un repintado no vuelve a animar. */
export function appear(el, delay = 0, { fade = false } = {}) {
  if (!el || reducedMotion()) return el;
  const cls = fade ? "fade-in" : "rise";
  if (delay) el.style.setProperty("--delay", `${delay}ms`);
  el.classList.add(cls);
  el.addEventListener("animationend", function off(e) {
    if (e.target !== el || e.animationName === "rise-fade" && !fade) return;
    el.classList.remove(cls); el.style.removeProperty("--delay"); el.removeEventListener("animationend", off);
  });
  return el;
}
export function staggerIn(list, { fade = false } = {}) {
  if (!list || reducedMotion()) return list;
  const cls = fade ? "stagger-fade" : "stagger";
  list.classList.add(cls);
  setTimeout(() => list.classList.remove(cls), 5 * 35 + (fade ? 200 : 450) + 60);
  return list;
}

/** Rebote chico en un elemento (éxito, el círculo del tilde fuera de una lista). */
export function pop(el) {
  if (!el || reducedMotion()) return el;
  el.animate({ scale: [0.85, 1] }, motion("pop"));
  return el;
}

/** Destello sobrio en el color del modo, desde el centro de un elemento. Para
    momentos raros: cerrar el último pendiente, guardar el primer recuerdo. */
export function glint(el) {
  if (!el || reducedMotion()) return;
  const r = el.getBoundingClientRect();
  const g = h("i", { class: "glint", "aria-hidden": "true", style: { left: `${r.left + r.width / 2}px`, top: `${r.top + r.height / 2}px` } });
  document.body.append(g);
  g.addEventListener("animationend", () => g.remove());
  setTimeout(() => g.remove(), 1200);
}

/* ───────────── Transición de vista ─────────────
   viewTransition(update) corre `update` dentro de document.startViewTransition;
   si la API no existe o hay «menos movimiento», corre `update` sin animar.
   Devuelve siempre { finished, ready, updateCallbackDone } (promesas que no fallan).
   vtName(el, "nombre") pone view-transition-name y lo saca al terminar la próxima
   transición: llamalo sobre el elemento viejo antes, y sobre el nuevo dentro de update. */
const named = new Set();
export function vtName(el, name) {
  if (!el) return el;
  el.style.viewTransitionName = name;
  named.add(el);
  return el;
}
const clearNames = () => { for (const el of named) el.style.viewTransitionName = ""; named.clear(); };
let vtBusy = null;
export function viewTransition(update) {
  const quiet = (p) => Promise.resolve(p).then(() => {}, () => {});
  if (!document.startViewTransition || reducedMotion() || document.hidden) {
    let out;
    try { out = update(); } finally { clearNames(); }
    const p = quiet(out);
    return { finished: p, ready: p, updateCallbackDone: p, skipTransition() {} };
  }
  vtBusy?.skipTransition();
  const vt = document.startViewTransition(update);
  vtBusy = vt;
  const finished = quiet(vt.finished).then(() => { if (vtBusy === vt) vtBusy = null; clearNames(); });
  return { finished, ready: quiet(vt.ready), updateCallbackDone: quiet(vt.updateCallbackDone), skipTransition: () => vt.skipTransition() };
}
