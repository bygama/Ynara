// Pantallas: Hoy, Agenda, Memoria y Tú. Una columna, cinco bloques como mucho.
// A la vista va lo frecuente; el detalle de cada cosa vive en su hoja.

import { app } from "./app.js";
import { state, update, applyPrefs, reset, exportData, reducedMotion } from "./state.js";
import { MODES, MODE } from "./data.js";
import { parseWhen, addEvent } from "./brain.js";
import { refreshField, pulse } from "./field.js";
import { spanishVoices, speak, voiceSupport } from "./voice.js";
import { haptic, appear, staggerIn, motion, viewTransition, vtName } from "./micro.js";
import {
  h, icon, toast, sheet, confirmModal, hhmm, dayDiff, startOfDay, cap, fechaLarga, relDia, cuando,
  haceCuanto, mesNombre, diaNombre, uid,
} from "./ui.js";
// Hoy y Agenda: movimiento y diamante compartidos, con espacio de nombres propio.
import * as fx from "./micro.js";
import * as uix from "./ui.js";
import * as store from "./state.js";

const pad2 = (n) => String(n).padStart(2, "0");
const SVG = "http://www.w3.org/2000/svg";
const s = (tag, attrs, ...kids) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v); el.append(...kids); return el; };

/** El diamante: la presencia de Ynara. */
export const dia = () => h("span", { class: "dia", "aria-hidden": "true" });
/** Titular que entra palabra por palabra, detrás de una máscara. Los nodos <em> llevan el acento. */
export function rise(parts) {
  let list = Array.isArray(parts) ? parts : [parts];
  const out = [];
  // Un saludo sin nombre («Buen día, » + «.») queda «Buen día.»: nunca «Buen día, .».
  const txt = (p) => (p instanceof Node ? p.textContent : String(p));
  const last = list.length - 1;
  if (last > 0 && txt(list[last]).trim() === "." && /,\s*$/.test(txt(list[last - 1])) && !(list[last - 1] instanceof Node)) {
    list = [...list.slice(0, last - 1), list[last - 1].replace(/,\s*$/, ".")];
  }
  let i = 0;
  for (const p of list) {
    const em = p instanceof Node, text = em ? p.textContent : p;
    for (const tok of text.split(/(\s+)/)) {
      if (!tok) continue;
      out.push(/^\s+$/.test(tok) ? " " : h("span", { class: "w", style: { "--wi": i++ } }, h("span", em ? { class: "em" } : null, tok)));
    }
  }
  return h("h1", { "aria-label": list.map((p) => (p instanceof Node ? p.textContent : p)).join("") }, out);
}
const head = (small, title) => h("div", { class: "head" }, small ? h("div", { class: "eyebrow" }, small) : null, rise(title));
const block = (title, ...kids) => h("section", { class: "block" }, title ? h("div", { class: "eyebrow" }, title) : null, kids);

function greeting(d) {
  const hr = d.getHours();
  return hr < 6 ? "Buenas noches" : hr < 13 ? "Buen día" : hr < 20 ? "Buenas tardes" : "Buenas noches";
}
function enCuanto(ts, now) {
  const m = Math.round((ts - now) / 6e4);
  if (m < 60) return `en ${Math.max(m, 1)} min`;
  const hs = Math.floor(m / 60), r = m % 60;
  return r ? `en ${hs} h ${r} min` : `en ${hs} h`;
}
/** «45 min», «1 h», «1 h 30 min». */
const duracion = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);
const isoDia = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const reduced = () => store.reducedMotion();
/** Pone nombre accesible a una hoja: su título. */
function nameSheet(dlg, id) {
  const h2 = dlg.querySelector(".sheet-head h2");
  if (!h2) return;
  h2.id = id;
  dlg.setAttribute("aria-labelledby", id);
}

/* ───────── El hilo: un día como vínculo con nodos ───────── */
function knot(e, now) {
  const end = e.start + e.dur * 6e4, t = now.getTime();
  const cls = end < t ? " past" : e.start <= t ? " live" : "";
  // El nodo y el título viajan hasta la hoja del evento al tocarlo.
  const dot = h("i"), title = h("span", { class: "ev-t" }, e.title);
  return h("button", { class: `knot${cls}`, style: { "--c": `var(--m-${e.mode})` }, dataset: { ev: e.id }, onClick: () => eventSheet(e, { dot, title }) },
    h("time", null, hhmm(new Date(e.start))), dot,
    h("span", { class: "what" }, title, e.place ? h("span", null, e.place) : null));
}
/** Un recordatorio en el hilo, a su hora. Tocarlo lo da por hecho (con deshacer). */
function remKnot(r) {
  const at = new Date(r.when);
  const b = h("button", { class: `knot rem${r.done ? " done" : ""}`, "aria-pressed": String(!!r.done), dataset: { rem: r.id }, "aria-label": `Recordatorio de las ${hhmm(at)}: ${r.text}. Hecho`, onClick: () => {
    const on = !r.done;
    update((st) => { const x = st.reminders.find((y) => y.id === r.id); if (x) x.done = on; }, { silent: true });
    r.done = on;
    b.setAttribute("aria-pressed", String(on));
    b.classList.toggle("done", on);
    haptic();
    if (on) toast("Listo, recordatorio hecho.", { label: "Deshacer", run: () => update((st) => { const x = st.reminders.find((y) => y.id === r.id); if (x) x.done = false; }) });
  } },
    h("time", null, hhmm(at)), h("i"),
    h("span", { class: "what" }, h("span", { class: "ev-t" }, r.text), h("span", null, "Recordatorio")));
  return b;
}
/** El ahora: el diamante de Ynara donde cae este momento del día. */
const ahora = (...kids) => h("div", { class: "knot now" }, h("time", null, "Ahora"), uix.diamond({ size: 32 }), h("div", { class: "what" }, kids));
/** Los eventos y recordatorios del día en orden, con el diamante donde cae el ahora. */
function hilo(events, now, here, rems = []) {
  const t = now.getTime(), rows = [];
  const items = [...events.map((e) => [e.start, knot(e, now)]), ...rems.map((r) => [r.when, remKnot(r)])].sort((a, b) => a[0] - b[0]);
  let placed = !here;
  for (const [at, el] of items) {
    if (!placed && at > t) { rows.push(here); placed = true; }
    rows.push(el);
  }
  if (!placed) rows.push(here);
  rows.forEach((r, i) => r.style.setProperty("--i", i));
  return h("div", { class: "hilo" }, rows);
}
/** El hilo se teje solo la primera vez que se ve cada pantalla; después entra con el fundido de la sección. */
const woven = new Set();
function weaveOnce(wrap, key) {
  if (woven.has(key)) return wrap;
  woven.add(key);
  wrap.classList.add("weave");
  return wrap;
}
/** Suma un nodo al hilo en su lugar, sin repintar, y lo hace aparecer. */
function tejer(wrap, e, now) {
  const k = knot(e, now), t = now.getTime();
  const at = (r) => (r.dataset.ev ? state.events.find((x) => x.id === r.dataset.ev)?.start ?? 0
    : r.dataset.rem ? state.reminders.find((x) => x.id === r.dataset.rem)?.when ?? 0 : t);
  wrap.insertBefore(k, [...wrap.children].find((r) => at(r) > e.start) || null);
  [...wrap.children].forEach((r, i) => r.style.setProperty("--i", i));
  return fx.appear(k);
}
const remsOn = (d) => state.reminders.filter((r) => dayDiff(new Date(r.when), d) === 0);

/* ───────── Hoy ───────── */
/** Lo que dice el ahora cuando no tiene nada para proponer. «Lo próximo» ya lo
    dice su carta en azul: acá va lo que pasa en este momento. */
function nowLine(todays, now) {
  const t = now.getTime();
  const live = todays.find((e) => e.start <= t && t < e.start + e.dur * 6e4);
  if (live) return `Estás en ${live.title} hasta las ${horita(new Date(live.start + live.dur * 6e4))}.`;
  const next = todays.find((e) => e.start > t);
  return next ? `Tenés libre hasta las ${horita(new Date(next.start))}.` : todays.length ? "Ya pasó todo lo de hoy." : "Hoy no tenés nada agendado.";
}
/** Lo que viene en las próximas dos semanas, en orden, desde ahora. */
const upcoming = (now) => state.events.filter((e) => e.start > now.getTime() && dayDiff(new Date(e.start), now) < 14).sort((a, b) => a.start - b.start);
/** La cuenta regresiva: «en 45 min» hoy; «mañana 10 hs» otro día. */
const countdown = (e, now) => (dayDiff(new Date(e.start), now) === 0 ? enCuanto(e.start, now.getTime()) : cuando(new Date(e.start), now));
const whereWhen = (e) => `${hhmm(new Date(e.start))}${e.place ? ` · ${e.place}` : ""}`;
/** Abre la hoja de un evento por id (siempre con los datos de ahora). */
const openEvent = (id) => { const e = state.events.find((x) => x.id === id); if (e) eventSheet(e); };
/** Lleva la cuenta regresiva al día cada medio minuto mientras el elemento siga en pantalla. */
function ticking(el, paint) {
  const timer = setInterval(() => { if (!el.isConnected) { clearInterval(timer); return; } paint(); }, 30e3);
}
let hoySeq = 0;
/** El primer hueco libre de hoy, de media hora en media hora y con aire desde ahora. */
function hueco(events, now, mins) {
  const from = new Date(now);
  from.setSeconds(0, 0);
  from.setMinutes(Math.ceil((now.getMinutes() + 20) / 30) * 30);
  const until = new Date(now).setHours(21, 0, 0, 0);
  for (let s = from.getTime(); s + mins * 6e4 <= until; s += 30 * 6e4) {
    if (!events.some((e) => s < e.start + e.dur * 6e4 && e.start < s + mins * 6e4)) return new Date(s);
  }
  return null;
}
const horita = (d) => (d.getMinutes() ? `${d.getHours()}:${pad2(d.getMinutes())}` : String(d.getHours()));

/** La hoja de un pendiente: corregir el texto, pasarlo a otro día o borrarlo. */
function taskSheet(t) {
  const now = new Date();
  let when = dayDiff(new Date(t.due), now) <= 0 ? 0 : 1, close = () => {};
  const input = h("input", { class: "input", id: "tk-t", value: t.title, autocomplete: "off", "aria-describedby": "tk-err" });
  const err = h("p", { class: "field-error", id: "tk-err", role: "status" });
  const days = [[0, "Hoy"], [1, "Mañana"], [7, "La semana que viene"]];
  const chips = days.map(([d, label]) => h("button", { type: "button", class: "chip", "aria-pressed": String(when === d), onClick: (e) => {
    when = d;
    for (const c of chips) c.setAttribute("aria-pressed", String(c === e.currentTarget));
  } }, label));
  const save = (e) => {
    e?.preventDefault();
    const v = input.value.trim();
    if (!v) { input.setAttribute("aria-invalid", "true"); err.textContent = "Escribí qué tenés que hacer."; input.focus(); return; }
    const due = new Date(now); due.setDate(due.getDate() + when); due.setHours(when ? 9 : now.getHours(), 0, 0, 0);
    update((st) => { const x = st.tasks.find((y) => y.id === t.id); if (x) Object.assign(x, { title: cap(v), due: due.getTime() }); });
    close();
    toast(when ? `Lo pasé para ${relDia(due, now)}.` : "Pendiente actualizado.");
  };
  const remove = () => {
    const copy = { ...t }, idx = state.tasks.findIndex((x) => x.id === t.id);
    update((st) => { st.tasks = st.tasks.filter((x) => x.id !== t.id); });
    close();
    toast("Pendiente borrado.", { label: "Deshacer", run: () => update((st) => { st.tasks.splice(Math.max(idx, 0), 0, copy); }) });
  };
  const dlg = sheet({
    title: "Pendiente",
    body: () => h("form", { class: "ev-body", id: "tk-form", onSubmit: save },
      h("div", { class: "field" }, h("label", { for: "tk-t" }, "Qué"), input, err),
      h("div", { class: "field" }, h("label", null, "Para"), h("div", { class: "chips", role: "group", "aria-label": "Para cuándo" }, chips))),
    foot: (c) => {
      close = c;
      return [
        h("button", { type: "button", class: "btn btn-quiet", style: { marginRight: "auto", color: "var(--error)" }, onClick: remove }, "Borrar"),
        h("button", { type: "button", class: "btn btn-ghost", onClick: () => close() }, "Cancelar"),
        h("button", { type: "submit", form: "tk-form", class: "btn btn-primary" }, "Guardar")];
    },
  });
  nameSheet(dlg, "tk-sheet-title");
  return dlg;
}

export function hoyView() {
  const now = new Date();
  const todays = state.events.filter((e) => dayDiff(new Date(e.start), now) === 0).sort((a, b) => a.start - b.start);
  const tasks = state.tasks.filter((t) => dayDiff(new Date(t.due), now) <= 0 || t.top).sort((a, b) => a.done - b.done || (b.top ? 1 : 0) - (a.top ? 1 : 0));

  // El ahora: una sola frase de Ynara. Si tiene algo para proponer, va acá, y lo
  // que aceptás entra al hilo como un nodo nuevo, sin repintar la pantalla.
  const n = state.nudge?.state === "open" ? state.nudge : null;
  const line = h("p");
  let acts = null, wrap = null;
  if (n) {
    const early = now.getHours() < 10;
    let start = new Date(now), slot = null;
    if (early) start.setHours(now.getHours() + 1, 0, 0, 0);
    else if ((slot = hueco(todays, now, 90))) start = slot;
    else { start.setDate(start.getDate() + 1); start.setHours(8, 30, 0, 0); }
    line.textContent = early ? n.text
      : slot ? `Mañana a las 10 entregás el informe mensual. ¿Te bloqueo hoy de ${horita(slot)} a ${horita(new Date(slot.getTime() + 90 * 6e4))} para cerrarlo tranquilo?`
      : "Mañana a las 10 entregás el informe mensual. ¿Te bloqueo un rato a primera hora para cerrarlo tranquilo?";
    const settle = (nudge) => {
      update((st) => { st.nudge.state = nudge; }, { silent: true });
      acts.remove();
      line.textContent = nowLine(todays, now);
      fx.appear(line, 0, { fade: true });
    };
    acts = h("div", { class: "acts" },
      h("button", { class: "link-btn", onClick: () => {
        const card = addEvent(early ? "Foco: cerrar la propuesta" : "Foco: cerrar el informe", start, 90);
        const ev = state.events.find((x) => x.id === card.ref);
        let k = null;
        if (ev && dayDiff(start, now) === 0) { todays.push(ev); todays.sort((a, b) => a.start - b.start); k = tejer(wrap, ev, now); }
        settle("done");
        paintNext();
        k?.focus({ preventScroll: true });
        toast(`Bloqueado ${cuando(start)}.`, { label: "Deshacer", run: () => update((st) => { st.events = st.events.filter((e) => e.id !== card.ref); st.nudge.state = "open"; }) });
      } }, n.yes),
      h("button", { class: "link-btn", style: { color: "var(--ink-soft)" }, onClick: () => settle("dismissed") }, n.no));
  } else {
    line.textContent = nowLine(todays, now);
  }
  // El hilo de hoy lleva también los recordatorios del día, a su hora.
  wrap = weaveOnce(hilo(todays, now, ahora(line, acts), remsOn(now)), "hoy");
  const seq = ++hoySeq;

  // «Lo próximo», en superficie de marca con el tinte del modo del evento y la
  // cuenta regresiva. En la columna hasta 1180 px; desde ahí es la carta de
  // adelante de la pila (html.has-side la saca de la columna).
  const nextCard = () => {
    const e = upcoming(now)[0];
    if (!e) return h("div", { class: "hoy-next", hidden: true });
    const count = h("b", { class: "hoy-count tnum" }, countdown(e, new Date()));
    const card = uix.brandSurface([
      h("span", { class: "eyebrow" }, "Lo próximo"),
      count,
      h("span", { class: "hoy-next-title" }, e.title),
      h("span", { class: "row-sub" }, whereWhen(e)),
    ], { tag: "button", type: "button", cls: "hoy-next", style: { "--tint": `var(--tint-${e.mode}, var(--tint-productividad))` }, onClick: () => openEvent(e.id) });
    ticking(card, () => { count.textContent = countdown(e, new Date()); });
    return card;
  };
  // Pila: adelante, lo próximo; atrás, lo que viene otros días (lo de hoy ya está en el hilo).
  const stackNode = () => {
    const up = upcoming(now);
    if (!up.length) return null;
    const [first, ...rest] = up;
    const later = rest.filter((e) => dayDiff(new Date(e.start), now) > 0);
    const list = [first, ...[...later, ...rest.filter((e) => !later.includes(e))].slice(0, 2)];
    const node = uix.stackCards({ key: "hoy-proximo", label: "Lo que viene", cards: list.map((e, i) => ({
      id: e.id, meta: i === 0 ? `Lo próximo · ${countdown(e, new Date())}` : cap(cuando(new Date(e.start), now)), title: e.title, sub: whereWhen(e), onClick: () => openEvent(e.id),
    })) });
    const meta = node.querySelector(`.scard[data-id="${CSS.escape(first.id)}"] .scard-meta`);
    if (meta) ticking(node, () => { meta.textContent = `Lo próximo · ${countdown(first, new Date())}`; });
    return node;
  };
  let next = nextCard();
  function paintNext() {
    const n = nextCard(); next.replaceWith(n); next = n;
    app.slots.stack(stackNode());
  }
  app.slots.stack(stackNode());

  // Rincón: sugerencias para pedirle a Ynara (cada una abre una charla con el pedido).
  // El rincón pagina solo según lo que entra (dos o tres filas).
  const ask = (text) => () => { app.pending = text; app.go("#/chat/nuevo"); };
  app.slots.corner({ title: "Pedile a Ynara", chips: [
    { label: "¿Qué tengo hoy?", onClick: ask("¿Qué tengo hoy?") },
    { label: "Hablar", primary: true, onClick: () => app.openVoice() },
    { label: "Un rato para la tesis", onClick: ask("Bloqueame una hora para la tesis mañana a las 8") },
    { label: "Regalo para Sofi", onClick: ask("¿Qué le regalo a Sofi?") },
    { label: "Llamar a Sofi", onClick: ask("Recordame llamar a Sofi hoy a las 18") },
    { label: "Desvío estándar", onClick: ask("Explicame el desvío estándar") },
  ] });

  // Pendientes: el tilde se dibuja; sumar uno hace entrar solo la fila nueva;
  // cerrar el último del día deja un destello en el color del modo. Cada uno
  // tiene su hoja para corregirlo, pasarlo a otro día o borrarlo.
  const allDone = () => tasks.length > 0 && tasks.every((x) => x.done);
  const fin = h("p", { class: "fin", hidden: !allDone() }, "Eso es todo por hoy.");
  const addTask = h("input", { type: "text", placeholder: "Sumar un pendiente", "aria-label": "Sumar un pendiente", autocomplete: "off" });
  const taskRow = (t) => {
    const b = h("button", { class: "task", "aria-pressed": String(t.done), dataset: { task: t.id }, onClick: () => {
      const on = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", String(on));
      update((st) => { st.tasks.find((y) => y.id === t.id).done = on; }, { silent: true });
      t.done = on;
      haptic();
      const closed = allDone();
      if (closed && fin.hidden) { fin.hidden = false; fx.appear(fin, 0, { fade: true }); } else fin.hidden = !closed;
      if (on && closed) fx.glint(b.querySelector(".check"));
    } }, h("span", { class: "check" }, icon("check")), h("span", { class: "row-title" }, t.title));
    return h("div", { class: "task-line" }, b,
      h("button", { type: "button", class: "icon-btn task-edit", "aria-label": `Editar «${t.title}»`, onClick: () => taskSheet(t) }, icon("editar", 18)));
  };
  // Abanico (≥ 1180 px): lo que quedó para otros días, que Hoy no muestra. Tocarlo abre su hoja.
  const later = state.tasks.filter((t) => !t.done && !t.top && dayDiff(new Date(t.due), now) > 0).sort((a, b) => a.due - b.due);
  app.slots.fan({ v: seq, title: "Para después",
    cards: later.length
      ? later.slice(0, 4).reverse().map((t) => ({ title: t.title, sub: cap(relDia(new Date(t.due), now)), onClick: () => taskSheet(t) }))
      : [{ title: "Nada para después", sub: "Lo de hoy está en la lista." }] });

  const rows = h("div", { class: "rows" }, tasks.slice(0, 5).map(taskRow));
  let more = null, expanded = false;
  const paintMore = () => {
    const extra = tasks.length - rows.children.length;
    if (extra > 0 && !more) rows.after(more = h("button", { type: "button", class: "link-btn more-btn", onClick: () => {
      // «Y N más» muestra el resto en el lugar.
      expanded = true;
      const shown = new Set([...rows.querySelectorAll(".task")].map((x) => x.dataset.task));
      const first = tasks.filter((t) => !shown.has(t.id)).map(taskRow);
      rows.append(...first);
      paintMore();
      first[0]?.querySelector(".task")?.focus();
    } }));
    if (more) { more.hidden = extra <= 0; more.textContent = `Y ${extra} más`; }
  };
  const addForm = h("form", { class: "add", onSubmit: (e) => {
    e.preventDefault();
    const v = addTask.value.trim(); if (!v) return;
    const t = { id: uid(), title: cap(v), due: Date.now(), done: false, mode: "productividad" };
    update((st) => { st.tasks.push(t); }, { silent: true });
    tasks.push(t);
    addTask.value = "";
    fin.hidden = true;
    // Entra donde la pondría un repintado: antes de lo hecho, y Hoy sigue mostrando cinco.
    const done = [...rows.querySelectorAll('.task[aria-pressed="true"]')].map((x) => x.closest(".task-line"));
    if (rows.children.length < 5 || done.length) {
      const row = taskRow(t);
      rows.insertBefore(row, done[0] || null);
      if (rows.children.length > 5) done.pop().remove();
      fx.appear(row);
    }
    paintMore();
    fit();
    // El campo no queda debajo de la barra: si quedó tapado, sube a la vista.
    const r = addForm.getBoundingClientRect();
    if (r.bottom > innerHeight - 120) addForm.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
  } }, icon("mas"), addTask);
  paintMore();
  // En dos columnas la lista vive arriba a la derecha y el rincón abajo a la
  // derecha: se corta antes («Y N más») para que, con el panel arriba de todo,
  // nada quede debajo del rincón. Quedan al menos dos filas; «Y N más» muestra el resto.
  function fit() {
    const side = rows.closest(".duo-side"), main = rows.closest("main"), corner = document.querySelector(".panel:not(.no-corner) .corner-in");
    if (!side || !main || !corner || getComputedStyle(side.parentElement).gridTemplateColumns.split(" ").length < 2) return;
    if (expanded || !side || !main) return;
    // Se mide como si el panel estuviera arriba de todo (scroll 0).
    const over = () => side.getBoundingClientRect().bottom + main.scrollTop > corner.getBoundingClientRect().top - 16;
    while (rows.children.length > 2 && over()) {
      rows.lastElementChild.remove();
      paintMore();
    }
  }
  queueMicrotask(fit);
  setTimeout(fit, 150);              // el rincón toma su alto real un momento después
  const onResize = () => { if (!rows.isConnected) { removeEventListener("resize", onResize); return; } fit(); };
  addEventListener("resize", onResize);

  // El encabezado lleva el territorio: ondas en una esquina y el campo de nodos, muy tenues.
  // En escritorio (.duo), el hilo es la columna principal y los pendientes la
  // secundaria, arriba a la derecha: no quedan debajo del campo flotante. En
  // angosto es una sola columna, en el mismo orden de siempre.
  return h("div", { class: "duo hoy-duo" },
    h("div", { class: "duo-full hoy-head" }, uix.waves({ cls: "hoy-waves" }), uix.nodeField("hoy-field"),
      head(cap(fechaLarga(now)), [`${greeting(now)}, `, h("em", null, `${state.user.name}.`)])),
    h("div", { class: "duo-main" }, next, wrap),
    h("div", { class: "duo-side" }, block("Pendientes", rows, more, addForm), fin));
}

/* ───────── Agenda ───────── */
let agendaDay = 0, agendaSeq = 0, agendaHash = "";

/** La hoja de un evento: abre en lectura y pasa a editar con un toque. Desde el
    hilo, su nodo y su título viajan hasta la hoja (View Transitions). Sin id,
    abre directo el formulario para cargarlo a mano. */
let evOpening = false;
export function eventSheet(ev, from) {
  if (evOpening) return;
  const isNew = !ev.id;
  let editing = isNew, mode = ev.mode || "productividad", close = () => {}, foot = null, dlgRef = null, saved = false;
  let title, when, dur, place, err;
  const node = h("i", { class: "ev-node", "aria-hidden": "true" });
  const name = h("span");
  const body = h("div", { class: "ev-body" });

  const reading = () => {
    const d = new Date(ev.start), end = new Date(ev.start + ev.dur * 6e4);
    const row = (label, value, focus) => h("button", { type: "button", class: "ev-row", "aria-label": `${label}: ${value}. Editar`, onClick: () => edit(focus) },
      h("span", null, label), h("b", null, value));
    return [
      // La confirmación de un cambio va adentro de la hoja: un aviso de afuera quedaría tapado.
      saved ? h("p", { class: "ev-saved", role: "status" }, icon("check", 16), "Cambios guardados.") : null,
      h("div", { class: "rows" },
        row("Cuándo", `${cap(relDia(d))}, de ${hhmm(d)} a ${hhmm(end)}`, "#ev-w"),
        ev.place ? row("Dónde", ev.place, "#ev-p") : null,
        row("Modo", MODE[mode]?.label ?? cap(mode), ".chip")),
    ];
  };
  const form = () => {
    const d = new Date(ev.start);
    const local = `${isoDia(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    title = h("input", { class: "input", id: "ev-t", value: ev.title || "", placeholder: "Qué es", "aria-describedby": "ev-err" });
    err = h("p", { class: "field-error", id: "ev-err", role: "status" });
    when = h("input", { class: "input", id: "ev-w", type: "datetime-local", value: local });
    dur = h("select", { class: "input", id: "ev-d" }, [15, 30, 45, 60, 90, 120, 180].map((m) => h("option", { value: m, selected: m === (ev.dur || 60) }, duracion(m))));
    place = h("input", { class: "input", id: "ev-p", value: ev.place || "", placeholder: "Opcional" });
    const chips = MODES.slice(0, 4).map((m) => h("button", { type: "button", class: "chip", "aria-pressed": String(mode === m.id), onClick: (e) => {
      mode = m.id; paintNode();
      for (const c of chips) c.setAttribute("aria-pressed", String(c === e.currentTarget));
    } }, m.label));
    // Un <form>: Enter guarda desde cualquier campo.
    return h("form", { class: "ev-form", id: "ev-form", onSubmit: (e) => { e.preventDefault(); save(); } },
      h("div", { class: "field" }, h("label", { for: "ev-t" }, "Título"), title, err),
      h("div", { class: "field" }, h("label", { for: "ev-w" }, "Cuándo"), when),
      h("div", { class: "field" }, h("label", { for: "ev-d" }, "Duración"), dur),
      h("div", { class: "field" }, h("label", { for: "ev-p" }, "Lugar"), place),
      h("div", { class: "field" }, h("label", null, "Modo"), h("div", { class: "chips", role: "group", "aria-label": "Modo" }, chips)));
  };
  const save = () => {
    const start = new Date(when.value).getTime();
    const bad = (input, text) => { input.setAttribute("aria-invalid", "true"); err.textContent = text; input.focus(); };
    title.removeAttribute("aria-invalid"); when.removeAttribute("aria-invalid");
    if (!title.value.trim()) { bad(title, "Ponele un título."); return; }
    if (Number.isNaN(start)) { bad(when, "Falta el día y la hora."); return; }
    const data = { title: cap(title.value.trim()), start, dur: +dur.value, place: place.value.trim() || undefined, mode };
    if (isNew) { update((st) => { st.events.push({ id: uid(), ...data }); }); close(); toast(`Agendado ${cuando(new Date(start))}.`); return; }
    update((st) => { Object.assign(st.events.find((e) => e.id === ev.id), data); });
    Object.assign(ev, data);
    editing = false; saved = true; paint();
    foot.querySelector(".ev-edit")?.focus();
  };
  const remove = () => {
    const copy = { ...ev };
    // Al irse la hoja, el foco va al nodo vecino del mismo día (o al hilo), no se pierde.
    const day = state.events.filter((e) => dayDiff(new Date(e.start), new Date(ev.start)) === 0).sort((a, b) => a.start - b.start);
    const i = day.findIndex((e) => e.id === ev.id), near = (day[i + 1] || day[i - 1])?.id;
    dlgRef?.addEventListener("close", () => setTimeout(() => {
      const to = (near && document.querySelector(`.knot[data-ev="${CSS.escape(near)}"]`)) || document.querySelector("#main .hilo .knot, #main h1");
      if (to) { if (!to.matches("button")) to.tabIndex = -1; to.focus({ preventScroll: true }); }
    }, 0), { once: true });
    update((st) => { st.events = st.events.filter((e) => e.id !== ev.id); });
    close();
    toast("Evento borrado.", { label: "Deshacer", run: () => update((st) => { st.events.push(copy); }) });
  };
  const buttons = () => (editing
    ? [h("button", { type: "button", class: "btn btn-ghost", onClick: () => {
        if (isNew) { close(); return; }
        editing = false; mode = ev.mode || "productividad"; paint();
        foot.querySelector(".ev-edit")?.focus();
      } }, "Cancelar"),
      h("button", { type: "submit", form: "ev-form", class: "btn btn-primary" }, "Guardar")]
    : [h("button", { type: "button", class: "btn btn-quiet", style: { marginRight: "auto", color: "var(--error)" }, onClick: remove }, "Borrar"),
      h("button", { type: "button", class: "btn btn-ghost ev-edit", onClick: () => edit() }, "Editar"),
      h("button", { type: "button", class: "btn btn-primary", onClick: () => close() }, "Listo")]);
  const paintNode = () => node.style.setProperty("--c", `var(--m-${mode})`);
  function paint() {
    paintNode();
    name.textContent = editing ? (isNew ? "Nuevo evento" : "Editar evento") : ev.title;
    body.replaceChildren(...[editing ? form() : reading()].flat().filter(Boolean));
    if (editing) fx.appear(body, 0, { fade: true });
    foot?.replaceChildren(...buttons());
  }
  function edit(focus) {
    editing = true; saved = false; paint();
    (focus ? body.querySelector(`${focus}[aria-pressed="true"]`) || body.querySelector(focus) : title)?.focus({ preventScroll: true });
  }
  const open = () => {
    const dlg = sheet({ title: [node, name], body: () => body, foot: (c) => { close = c; return []; } });
    dlgRef = dlg;
    foot = dlg.querySelector(".sheet-foot");
    nameSheet(dlg, "ev-sheet-title");
    paint();
    return dlg;
  };

  // Continuidad: la fila del hilo crece hasta ser la hoja y su nodo y su título
  // viajan con ella. Sin la API o con menos movimiento, la hoja entra como siempre.
  const row = from?.dot?.parentElement;
  const travel = row?.isConnected && document.startViewTransition && !reduced() && !document.hidden;
  if (!travel) return open();
  evOpening = true;
  fx.vtName(row, "ev-sheet");
  fx.vtName(from.dot, "ev-node");
  fx.vtName(from.title, "ev-title");
  const vt = fx.viewTransition(() => {
    for (const el of [row, from.dot, from.title]) el.style.viewTransitionName = "";
    const dlg = open();
    dlg.classList.add("vt-in");          // la hoja no se desliza: la fila crece hasta ella
    fx.vtName(dlg.firstElementChild, "ev-sheet");
    fx.vtName(node, "ev-node");
    fx.vtName(name, "ev-title");
    evOpening = false;
  });
  vt.finished.then(() => { evOpening = false; });
  return null;
}

/* La Agenda no tiene tope: la tira muestra una semana (desde hoy, de a siete) y
   se avanza o se vuelve de a semanas. Al entrar abre hoy, o el día de la ruta
   (#/agenda/AAAA-MM-DD), y agendar algo lejos lleva a ese día. */
export function agendaView() {
  const now = new Date();
  const dayAt = (i) => { const d = startOfDay(now); d.setDate(d.getDate() + i); return d; };
  const on = (d) => state.events.filter((e) => dayDiff(new Date(e.start), d) === 0).sort((a, b) => a.start - b.start);
  const weekOf = (i) => Math.floor(i / 7) * 7;

  // Entrar a la sección (o pedir un día por la ruta) ubica el día; un repintado lo respeta.
  const entering = !document.querySelector("#main .week");
  const arg = location.hash.split("/")[2] || "";
  if (entering || location.hash !== agendaHash) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(arg);
    agendaDay = m ? dayDiff(new Date(+m[1], +m[2] - 1, +m[3]), now) : entering ? 0 : agendaDay;
  }
  agendaHash = location.hash;
  let ws = weekOf(agendaDay);

  const makeHead = () => {
    const sel = dayAt(agendaDay);
    return head(`${cap(mesNombre(sel))} ${sel.getFullYear()}`, `${cap(diaNombre(sel))} ${sel.getDate()}`);
  };
  const makeDay = () => {
    const sel = dayAt(agendaDay), list = on(sel), rems = remsOn(sel), here = agendaDay === 0 ? ahora() : null;
    return h("div", { class: "day-body" },
      list.length || rems.length || here ? hilo(list, now, here, rems) : null,
      list.length || rems.length ? null : h("div", { class: "empty" }, h("b", null, `Nada agendado ${relDia(sel, now)}`), "Escribilo acá abajo y lo sumo."));
  };
  let title = makeHead(), day = makeDay(), side = null;
  if (entering) weaveOnce(day.querySelector(".hilo") || h("i"), "agenda");
  // La secundaria: el resumen del día elegido (cuánto tiene, su rato libre más
  // largo y de qué está hecho) y, sin la columna derecha, los próximos días con algo.
  const makeSide = () => {
    const sel = dayAt(agendaDay), list = on(sel), rems = remsOn(sel);
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const parts = [];
    if (list.length) parts.push(plural(list.length, "evento", "eventos"));
    if (rems.length) parts.push(plural(rems.length, "recordatorio", "recordatorios"));
    const kids = [h("p", { class: "sum-big" }, parts.length ? parts.join(" y ") : "Un día libre")];
    if (list.length) {
      const last = list.reduce((m, e) => Math.max(m, e.start + e.dur * 6e4), 0);
      kids.push(h("p", { class: "row-sub" }, `De ${hhmm(new Date(list[0].start))} a ${hhmm(new Date(last))}`));
      // El rato libre más largo, entre las 8 y las 22 (hoy, desde ahora).
      const from = new Date(sel); from.setHours(8, 0, 0, 0);
      let t = agendaDay === 0 ? Math.max(from.getTime(), now.getTime()) : from.getTime();
      const end = new Date(sel).setHours(22, 0, 0, 0);
      let best = null;
      for (const e of list) {
        if (e.start - t >= 30 * 6e4 && (!best || e.start - t > best[1] - best[0])) best = [t, e.start];
        t = Math.max(t, e.start + e.dur * 6e4);
      }
      if (end - t >= 30 * 6e4 && (!best || end - t > best[1] - best[0])) best = [t, end];
      if (best) kids.push(h("p", { class: "sum-free" }, h("span", { class: "row-sub" }, "Rato libre más largo"), h("b", { class: "tnum" }, `De ${horita(new Date(best[0]))} a ${horita(new Date(best[1]))}`)));
      // De qué está hecho el día: una barra por modo, en su color.
      const count = {};
      for (const e of list) count[e.mode] = (count[e.mode] || 0) + 1;
      const modes = Object.entries(count).sort((a, b) => b[1] - a[1]);
      kids.push(h("div", { class: "sum-modes" },
        h("div", { class: "sum-bar", "aria-hidden": "true" }, modes.map(([m, n]) => h("i", { style: { flex: n, background: `var(--m-${m})` } }))),
        h("p", { class: "row-sub" }, modes.map(([m, n]) => `${MODE[m]?.label ?? cap(m)} ${n}`).join(" · "))));
    }
    const ahead = [];
    for (let i = agendaDay + 1; i < agendaDay + 14 && ahead.length < 3; i++) { const l = on(dayAt(i)); if (l.length) ahead.push([i, l]); }
    const aheadEl = ahead.length ? h("section", { class: "block agenda-ahead" }, h("div", { class: "eyebrow" }, "Lo que viene"),
      h("div", { class: "rows" }, ahead.map(([i, l]) => h("button", { type: "button", class: "row ahead-row", onClick: () => { show(i); week.querySelector('.day[aria-pressed="true"]')?.focus({ preventScroll: true }); } },
        h("span", { class: "ahead-day" }, cap(relDia(dayAt(i), now))), h("span", { class: "row-title" }, l[0].title), h("span", { class: "row-sub" }, l.length > 1 ? `y ${l.length - 1} más` : hhmm(new Date(l[0].start))))))) : null;
    return h("div", { class: "duo-side" }, block(agendaDay === 0 ? "Tu día" : cap(relDia(sel, now)), ...kids), aheadEl);
  };

  // La semana: siete días y un marcador que se desliza; las flechas cambian de semana.
  const week = h("div", { class: "week", role: "group" }, h("i", { class: "day-ind", "aria-hidden": "true" }));
  let btns = [];
  function paintWeek() {
    btns = Array.from({ length: 7 }, (_, k) => {
      const d = dayAt(ws + k);
      return h("button", { class: "day", "aria-pressed": String(ws + k === agendaDay), "aria-label": fechaLarga(d), onClick: () => show(ws + k) },
        h("span", null, diaNombre(d).slice(0, 3)), h("b", null, String(d.getDate())), h("em"));
    });
    week.replaceChildren(week.firstElementChild, ...btns);
    const a = dayAt(ws), b = dayAt(ws + 6);
    week.setAttribute("aria-label", `Semana del ${a.getDate()}${a.getMonth() !== b.getMonth() ? ` de ${mesNombre(a)}` : ""} al ${b.getDate()} de ${mesNombre(b)}`);
    week.style.setProperty("--day", agendaDay - ws);
    paintDots();
  }
  // El punto de cada día lleva el color del modo de su primer evento.
  function paintDots() {
    btns.forEach((b, k) => {
      const first = on(dayAt(ws + k))[0];
      b.classList.toggle("has", !!first);
      b.lastElementChild.style.setProperty("--c", first ? `var(--m-${first.mode})` : "");
    });
  }
  const prev = h("button", { type: "button", class: "icon-btn", "aria-label": "Semana anterior", onClick: () => show(agendaDay - 7) }, icon("atras", 20));
  const nextW = h("button", { type: "button", class: "icon-btn wk-next", "aria-label": "Semana siguiente", onClick: () => show(agendaDay + 7) }, icon("atras", 20));
  const today = h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => show(0) }, "Hoy");
  const nav = h("div", { class: "week-nav" }, today, prev, nextW);
  const paintNav = () => { today.hidden = agendaDay === 0; };
  const headRow = h("div", { class: "agenda-head" }, title, nav);

  // Cambiar de día no repinta la pantalla: el marcador se desliza, el título
  // cambia en el lugar y el día entra desde el lado hacia el que te movés. Si
  // cambia la semana, la tira se rearma sin deslizar.
  function show(i, fresh) {
    if (i === agendaDay && !fresh) return;
    const dir = Math.sign(i - agendaDay);
    agendaDay = i;
    if (weekOf(i) !== ws) {
      ws = weekOf(i);
      week.classList.add("jump");
      paintWeek();
      week.getBoundingClientRect();
      requestAnimationFrame(() => week.classList.remove("jump"));
    } else {
      btns.forEach((b, k) => b.setAttribute("aria-pressed", String(ws + k === i)));
      week.style.setProperty("--day", i - ws);
      paintDots();
    }
    paintNav();
    const t = makeHead(), d = makeDay();
    title.replaceWith(t); day.replaceWith(d);
    title = t; day = d;
    const sd = makeSide(); side?.replaceWith(sd); side = sd;
    if (dir) d.classList.add(dir > 0 ? "from-r" : "from-l");
    const k = fresh ? d.querySelector(`.knot[data-ev="${CSS.escape(fresh)}"]`) : null;
    if (k) fx.appear(k, dir ? 4 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--stagger")) || 35) : 0);
    agendaHash = location.hash;
  }
  paintWeek();
  paintNav();

  // Alta en lenguaje natural. Si no entiende cuándo, lo dice al lado del campo y
  // ofrece cargarlo a mano.
  const quick = h("input", { type: "text", placeholder: "Qué y cuándo, como «dentista mañana 19 hs»", "aria-label": "Agregar un evento escribiendo qué y cuándo", autocomplete: "off", "aria-describedby": "quick-err" });
  const quickErr = h("p", { class: "field-error quick-err", id: "quick-err", role: "status" });
  const byHand = (text) => {
    const at = dayAt(agendaDay);
    if (agendaDay === 0) at.setHours(Math.min(now.getHours() + 1, 22), 0, 0, 0); else at.setHours(9, 0, 0, 0);
    eventSheet({ title: text, start: at.getTime(), dur: 60, mode: "productividad" });
  };
  const quickForm = h("form", { class: "add", onSubmit: (e) => {
    e.preventDefault();
    const v = quick.value.trim(); if (!v) return;
    const w = parseWhen(v, now);
    if (!w.date) {
      quickErr.replaceChildren("No entendí cuándo. Probá «mañana 19 hs» o ",
        h("button", { type: "button", class: "link-btn", onClick: () => { quickErr.replaceChildren(); byHand(cap(v)); } }, "cargalo a mano"), ".");
      quick.setAttribute("aria-invalid", "true");
      return;
    }
    quickErr.replaceChildren(); quick.removeAttribute("aria-invalid");
    const chars = v.split(""); for (const [a, b] of w.used) for (let i = a; i < b; i++) chars[i] = " ";
    const name = cap(chars.join("").replace(/\s+/g, " ").trim().replace(/\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)$/i, "").replace(/\s+(a|el|para|en)$/i, "")) || "Evento";
    const card = addEvent(name, w.date);
    quick.value = "";
    show(dayDiff(w.date, now), card.ref);
    app.slots.stack(stackSpec());
    toast(`Agendado ${cuando(w.date)}.`, { label: "Deshacer", run: () => update((st) => { st.events = st.events.filter((x) => x.id !== card.ref); }) });
  } }, icon("mas"), quick);
  quick.addEventListener("input", () => { if (quickErr.firstChild) { quickErr.replaceChildren(); quick.removeAttribute("aria-invalid"); } });

  // Huecos del marco. `v` cambia en cada render: los clics llaman a este render.
  const seq = ++agendaSeq;
  const jump = (i) => () => { show(i); week.querySelector('.day[aria-pressed="true"]')?.focus({ preventScroll: true }); };
  app.slots.corner({ v: seq, title: "Agenda rápida", chips: [
    { label: "Sumar evento", primary: true, onClick: () => quick.focus() },
    { label: "Hoy", onClick: jump(0) },
    { label: "Mañana", onClick: jump(1) },
    { label: "Semana que viene", onClick: () => jump(weekOf(agendaDay) + 7)() },
    { label: "¿Qué tengo esta semana?", onClick: () => { app.pending = "¿Qué tengo esta semana?"; app.go("#/chat/nuevo"); } },
    { label: "Un rato de foco", onClick: () => { app.pending = "Bloqueame una hora de foco mañana a las 9"; app.go("#/chat/nuevo"); } },
  ] });
  // Pila: los próximos días con algo agendado (hasta dos semanas); tocar la de adelante abre ese día.
  const stackSpec = () => {
    const ahead = [];
    for (let i = 1; i < 14 && ahead.length < 3; i++) { const list = on(dayAt(i)); if (list.length) ahead.push([i, list]); }
    if (!ahead.length) return null;
    return { v: seq, key: "agenda-dias", label: "Los próximos días", cards: ahead.map(([i, list]) => ({
      id: `d${i}`, meta: i === 1 ? "Mañana" : `${cap(diaNombre(dayAt(i)))} ${dayAt(i).getDate()}`, title: list[0].title,
      sub: `${hhmm(new Date(list[0].start))}${list.length > 1 ? ` · y ${list.length - 1} más` : list[0].place ? ` · ${list[0].place}` : ""}`,
      onClick: jump(i),
    })) };
  };
  app.slots.stack(stackSpec());
  // Abanico: los recordatorios que vienen; tocar uno lleva a su día (en el hilo, a su hora).
  const pend = state.reminders.filter((r) => !r.done && dayDiff(new Date(r.when), now) >= 0).sort((a, b) => a.when - b.when);
  app.slots.fan({ v: seq, title: "Recordatorios", action: { label: "Pedirle un recordatorio a Ynara", icon: "mas", onClick: () => app.go("#/chat/nuevo") },
    cards: pend.length
      ? pend.slice(0, 4).reverse().map((r) => ({ title: r.text, sub: cap(cuando(new Date(r.when), now)), onClick: jump(dayDiff(new Date(r.when), now)) }))
      : [{ title: "Nada para recordar", sub: "Pedímelo y te aviso." }] });

  // El día toma la trama «Continuidad» como textura, muy tenue, detrás del hilo.
  const dayBlock = block(null, day, quickForm, quickErr);
  dayBlock.classList.add("agenda-day");
  dayBlock.prepend(uix.trama("agenda-trama"));
  side = makeSide();
  // En escritorio (.duo): el título y la semana arriba, el día como principal y su resumen al costado.
  return h("div", { class: "duo agenda-duo" },
    h("div", { class: "duo-full agenda-top" }, headRow, week),
    h("div", { class: "duo-main" }, dayBlock),
    side);
}

/* ───────── Memoria ───────── */
let memFilter = "todo";
const TYPES = { hecho: "Hecho", momento: "Momento", costumbre: "Hábito" };
// Autoría: lo que dijiste vos va lleno; lo que Ynara infirió queda hueco hasta que lo confirmes.
const memGuessed = (m) => /^(Lo fui notando|Resumen)/.test(m.source);
const memInferred = (m) => !m.confirmed && memGuessed(m);
// Visto desde Memoria, «esta conversación» ya no es esta: se nombra la charla.
const memSource = (m) => m.source.replace(/en esta conversación/i, "en una charla");
const memChat = (m) => (/^conversación actual$/i.test(m.chat) ? "una charla reciente" : `«${m.chat}»`);
/** Nombre accesible para una hoja: su título (y, si hay, el texto que la explica). */
function labelSheet(dlg, describe) {
  const t = dlg.querySelector(".sheet-head h2"), id = `hoja-${uid()}`;
  if (t) { t.id = id; dlg.setAttribute("aria-labelledby", id); }
  if (describe) { describe.id ||= `${id}-d`; dlg.setAttribute("aria-describedby", describe.id); }
  return dlg;
}

/** La hoja de un recuerdo: se lee primero y se corrige con un toque. En edición, el pie
    pasa a Cancelar y Guardar (como la hoja de evento). Con `from` ({ x, y, size, color }
    en pantalla), el nodo de la red viaja hasta la hoja. */
export function memorySheet(m, { from } = {}) {
  let editing = false, foot = null, area = null, saved = false;
  const node = h("span", { class: `mem-node${memInferred(m) ? " inf" : ""}`, "aria-hidden": "true", style: { "--c": `var(--m-${m.mode})` } });
  const wrap = h("div", { class: "mem-sheet" });
  const err = h("p", { class: "field-err", id: `mem-err-${m.id}`, role: "alert", hidden: true }, "Escribí algo para guardarlo, o tocá Cancelar.");
  const edit = () => { editing = true; saved = false; paint(); area.focus(); };
  const stopEditing = () => { editing = false; paint(); foot.querySelector(".mem-edit")?.focus(); };
  const save = () => {
    const v = area.value.trim();
    if (!v) { err.hidden = false; area.setAttribute("aria-invalid", "true"); area.focus(); return; }
    if (v !== m.text) { update((st) => { const x = st.memories.find((y) => y.id === m.id); if (x) x.text = v; }); m.text = v; saved = true; }
    stopEditing();
  };
  const forget = (close) => {
    const copy = { ...m }, idx = state.memories.findIndex((x) => x.id === m.id);
    update((st) => { st.memories = st.memories.filter((x) => x.id !== m.id); });
    close();
    toast("Olvidado.", { label: "Deshacer", run: () => update((st) => { st.memories.splice(Math.max(idx, 0), 0, copy); }) });
  };
  function paint() {
    err.hidden = true;
    area = h("textarea", { class: "textarea", rows: 3, "aria-label": "Texto del recuerdo", "aria-describedby": err.id }, m.text);
    area.addEventListener("input", () => { if (!err.hidden && area.value.trim()) { err.hidden = true; area.removeAttribute("aria-invalid"); } });
    wrap.replaceChildren(...[
      h("div", { class: "mem-sheet-q" }, node, editing ? area : h("p", { class: `quote${memInferred(m) ? " inf" : ""}` }, `«${m.text}»`)),
      editing ? err : null,
      // La confirmación queda adentro de la hoja, donde se mira (un aviso quedaría detrás).
      !editing && saved ? h("p", { class: "mem-saved", role: "status" }, "Listo, lo corregí.") : null,
      editing ? null : h("div", { class: "source" }, h("div", { class: "eyebrow" }, "De dónde salió"), h("span", null, memSource(m)), h("span", { class: "muted small" }, `Conversación: ${memChat(m)}${m.sensitive ? " · Sensible" : ""}`)),
    ].filter(Boolean));
    foot?.replaceChildren(...(editing
      ? [h("button", { class: "btn btn-ghost", onClick: stopEditing }, "Cancelar"),
         h("button", { class: "btn btn-primary", onClick: save }, "Guardar")]
      : [h("button", { class: "btn btn-quiet", style: { marginRight: "auto", color: "var(--error)" }, onClick: () => forget(closeSheet) }, "Olvidar"),
         h("button", { class: "btn btn-ghost mem-edit", onClick: edit }, "Corregir"),
         h("button", { class: "btn btn-primary", onClick: () => closeSheet() }, "Listo")]));
  }
  let closeSheet = () => {};
  const open = () => {
    const dlg = sheet({
      eyebrow: `${TYPES[m.type]} · ${haceCuanto(new Date(m.date))}`,
      title: "Recuerdo",
      body: () => wrap,
      foot: (close) => { closeSheet = close; return []; },
    });
    foot = dlg.querySelector(".sheet-foot");
    paint();
    labelSheet(dlg);
    if (from) {
      // La hoja no entra con su keyframe: la lleva la transición, junto con el nodo.
      dlg.classList.add("via-node");
      vtName(node, "mem-node");
      vtName(dlg.querySelector(".sheet-in"), "mem-sheet");
    }
    return dlg;
  };
  // Sin transición de vista (navegador sin la API, menos movimiento, pestaña oculta) la hoja entra como siempre.
  if (!from || !document.startViewTransition || reducedMotion() || document.hidden) { from = null; return open(); }
  // Una copia del nodo, ya hecho diamante, sobre la red: es lo que viaja.
  const fly = h("i", { class: `mem-fly${memInferred(m) ? " inf" : ""}`, "aria-hidden": "true", style: {
    left: `${from.x}px`, top: `${from.y}px`, width: `${from.size}px`, height: `${from.size}px`, "--c": from.color || `var(--m-${m.mode})` } });
  document.body.append(fly);
  vtName(fly, "mem-node");
  viewTransition(() => { fly.remove(); open(); });
}

/* La memoria no es una lista: es una red que se lee. Dos recuerdos se vinculan
   si hablan de lo mismo o salieron de la misma charla, y cada vínculo dice por
   qué. Cada isla lleva el nombre de su tema. Elegir un punto lo vuelve diamante
   y muestra qué guarda, de dónde salió y con qué se conecta. */
const TOPICS = [["Tesis", /tesis/i], ["Estudio", /estudi|parcial|estad[ií]stica|rend[ií]s/i], ["Trabajo", /agencia|cliente|entrega|trabaj/i], ["Descanso", /dorm|quemad|pantallas|de noche|a la mañana/i], ["Tu gente", /hermana|amig|f[uú]tbol|cumple/i]];
/** El tema principal de un recuerdo: el primero de TOPICS que aparece en su texto. */
const memTopic = (m) => TOPICS.find(([, t]) => t.test(m.text))?.[0] ?? null;
/** Vínculos ralos, para que la red se lea con muchos recuerdos: dentro de cada tema, un hilo
    por fecha (y un cierre si el tema es grande); entre temas, un solo vínculo «Misma charla»
    por recuerdo, hacia el más cercano en fecha. */
function memoryLinks(items) {
  const out = [], seen = new Set();
  const add = (a, b, why) => { const k = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`; if (a === b || seen.has(k)) return; seen.add(k); out.push([a.id, b.id, why]); };
  const groups = new Map();
  for (const m of items) { const t = memTopic(m); if (t) { if (!groups.has(t)) groups.set(t, []); groups.get(t).push(m); } }
  for (const [t, g] of groups) {
    g.sort((x, y) => x.date - y.date);
    for (let i = 1; i < g.length; i++) add(g[i - 1], g[i], t);
    if (g.length > 3) add(g[0], g[g.length - 1], t);
  }
  for (const m of items) {
    const t = memTopic(m);
    const peers = items.filter((x) => x !== m && x.chat === m.chat && memTopic(x) !== t);
    if (peers.length) add(m, peers.sort((a, b) => Math.abs(a.date - m.date) - Math.abs(b.date - m.date))[0], "Misma charla");
  }
  return out;
}
/** Ubica los nodos: los vinculados se acercan, el resto se separa, y el dibujo se estira
    para usar la caja entera (sin amontonarse en el centro). Siempre da el mismo dibujo. */
function layout(items, links, W, H, rest, push) {
  // Arranque por temas: cada tema en su sector del círculo, así las islas no se cruzan.
  const order = [...items].sort((a, b) => (TOPICS.findIndex(([n]) => n === memTopic(a)) + 99) % 99 - (TOPICS.findIndex(([n]) => n === memTopic(b)) + 99) % 99);
  const P = order.map((m, i) => { const t = (i / order.length) * 6.2832; return { id: m.id, x: W / 2 + Math.cos(t) * W * 0.3, y: H / 2 + Math.sin(t) * H * 0.3 }; });
  const by = new Map(P.map((q) => [q.id, q]));
  for (let it = 0; it < 300; it++) {
    for (const q of P) { q.fx = (W / 2 - q.x) * 0.006; q.fy = (H / 2 - q.y) * 0.008; }
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const u = P[i], v = P[j], dx = u.x - v.x, dy = u.y - v.y, d = Math.max(14, Math.hypot(dx, dy)), f = push / (d * d);
      u.fx += (dx / d) * f; u.fy += (dy / d) * f; v.fx -= (dx / d) * f; v.fy -= (dy / d) * f;
    }
    for (const [m, n] of links) {
      const u = by.get(m), v = by.get(n); if (!u || !v) continue;
      const dx = v.x - u.x, dy = v.y - u.y, d = Math.hypot(dx, dy) || 1, f = (d - rest) * 0.02;
      u.fx += (dx / d) * f; u.fy += (dy / d) * f; v.fx -= (dx / d) * f; v.fy -= (dy / d) * f;
    }
    for (const q of P) { q.x = Math.min(W - 30, Math.max(30, q.x + q.fx)); q.y = Math.min(H - 26, Math.max(44, q.y + q.fy)); }
  }
  // Estirar a la caja (con tope, para que tres puntos no se vayan a las esquinas).
  if (P.length > 1) {
    const xs = P.map((q) => q.x), ys = P.map((q) => q.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const sx = Math.min(2, (W - 76) / Math.max(1, x1 - x0)), sy = Math.min(2, (H - 44 - 40) / Math.max(1, y1 - y0));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, mx = W / 2, my = 44 + (H - 44 - 40) / 2;
    for (const q of P) { q.x = mx + (q.x - cx) * sx; q.y = my + (q.y - cy) * sy; }
  }
  return by;
}
/** Islas de la red (recuerdos conectados entre sí) con el tema que más se repite en cada una. */
function islands(items, links) {
  const root = new Map(items.map((m) => [m.id, m.id]));
  const find = (id) => { while (root.get(id) !== id) id = root.get(id); return id; };
  // Las islas son los temas: los vínculos «Misma charla» cruzan, pero no las funden.
  for (const [x, y, why] of links) if (why !== "Misma charla") root.set(find(x), find(y));
  const out = new Map();
  for (const m of items) { const r = find(m.id); if (!out.has(r)) out.set(r, { ids: [], why: {} }); out.get(r).ids.push(m.id); }
  for (const [x, , why] of links) if (why !== "Misma charla") { const g = out.get(find(x)); g.why[why] = (g.why[why] || 0) + 1; }
  return [...out.values()].filter((g) => g.ids.length > 1).map((g) => ({ ids: g.ids, name: Object.entries(g.why).sort((p, q) => q[1] - p[1])[0]?.[0] }));
}

let memSel = null;
// Los huecos del marco (rincón, pila y abanico) guardan sus specs entre repintados:
// sus clics llaman a la vista viva por acá, nunca a una vieja.
const memLive = {};
const MEM_TABS = [["todo", "Todo"], ["hecho", "Hechos"], ["momento", "Momentos"], ["costumbre", "Hábitos"]];
// La red se teje la primera vez que entrás en la sesión; después, la pantalla entra con su fundido.
let memWoven = false;

export function memoriaView() {
  const all = [...state.memories].sort((x, y) => y.date - x.date);
  const entering = !document.querySelector("main .red");
  const title = head(state.settings.memoryPaused ? "En pausa: no guardo nada nuevo" : null, "Lo que recuerdo de vos");
  const label = (m) => `${memInferred(m) ? "Lo inferí · " : memGuessed(m) ? "Confirmado · " : ""}${memGuessed(m) ? haceCuanto(new Date(m.date)) : cap(haceCuanto(new Date(m.date)))}${m.sensitive ? " · Sensible" : ""}`;
  if (!all.length) {
    app.slots.corner(null); app.slots.stack(null);
    app.slots.fan({ title: "Temas", action: { label: "Contarle algo a Ynara", icon: "dialogo", onClick: () => app.go("#/chat/nuevo") }, cards: [] });
    return h("div", { class: "col mem-view" }, title, h("div", { class: "empty" }, h("b", null, "Todavía no hay nada acá"), "Lo que me cuentes va a ir apareciendo."));
  }

  // El tamaño de la red sigue a la composición: angosta en móvil, ancha y alta cuando el
  // panel de escritorio pone la tarjeta al costado (los mismos cortes que .duo).
  const narrow = matchMedia("(max-width: 640px)").matches;
  const wide = matchMedia("(min-width: 1006px)").matches;
  const W = narrow ? 340 : wide ? 540 : 560, H = narrow ? 340 : wide ? 500 : 400;
  const rest = narrow ? 64 : wide ? 104 : 96, push = narrow ? 2400 : wide ? 7600 : 6400;
  const links = memoryLinks(all), base = layout(all, links, W, H, rest, push);
  const near = (id) => links.filter((l) => l[0] === id || l[1] === id).map((l) => ({ m: all.find((m) => m.id === (l[0] === id ? l[1] : l[0])), why: l[2] }));
  const shown = () => all.filter((m) => memFilter === "todo" || m.type === memFilter);
  if (!shown().length) memFilter = "todo";
  if (!shown().some((m) => m.id === memSel)) memSel = shown()[0].id;

  // Los nodos se dibujan en el origen y se ubican con transform: así se reacomodan con resorte.
  const net = s("svg", { class: "red has-sel", viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": "Red de recuerdos. Elegí un punto para abrirlo." });
  const lines = links.map(([a, b], i) => s("line", { "data-a": a, "data-b": b, pathLength: 1, style: `--i: ${i}` }));
  const islas = s("g", { class: "islas" });
  net.append(...lines, islas);
  const nodes = new Map();
  all.forEach((m, i) => {
    const tip = s("title"); tip.textContent = m.text;
    const g = s("g", { tabindex: "0", role: "button", "aria-haspopup": "dialog", "aria-label": m.text, "data-mem": m.id, "data-type": m.type, class: `n${memInferred(m) ? " inf" : ""}`, style: `--c: var(--m-${m.mode}); --i: ${i}` },
      tip, s("circle", { class: "hit", r: 22 }), s("circle", { class: "halo", r: 15 }), s("rect", { class: "p", x: -5, y: -5, width: 10, height: 10 }));
    const b = base.get(m.id); g.style.transform = `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
    g.addEventListener("click", () => open(m.id));
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(m.id); } });
    nodes.set(m.id, g);
    net.append(g);
  });

  /** Enciende el elegido, sus vecinos y sus vínculos. */
  function light(id) {
    const ids = new Set(near(id).map((r) => r.m.id));
    for (const [nid, n] of nodes) { n.classList.toggle("sel", nid === id); n.classList.toggle("rel", ids.has(nid)); n.setAttribute("aria-pressed", String(nid === id)); }
    for (const l of lines) l.classList.toggle("on", l.dataset.a === id || l.dataset.b === id);
    for (const t of islas.children) t.classList.toggle("on", t.dataset.ids.split(" ").includes(id));
  }

  /** Ubica la red según el filtro. Con `animate`, los nodos viajan con el resorte suave;
      los vínculos y los nombres de isla se apagan mientras tanto y vuelven a su lugar nuevo. */
  let redraw = 0;
  function place(animate) {
    const vis = shown(), ids = new Set(vis.map((m) => m.id));
    const sub = links.filter(([a, b]) => ids.has(a) && ids.has(b));
    const pos = memFilter === "todo" ? base : layout(vis, sub, W, H, rest, push);
    for (const [id, g] of nodes) {
      const on = ids.has(id);
      if (on) { const p = pos.get(id); g.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`; }
      g.classList.toggle("off", !on);
      g.setAttribute("tabindex", on ? "0" : "-1");
      if (on) g.removeAttribute("aria-hidden"); else g.setAttribute("aria-hidden", "true");
    }
    const draw = () => {
      for (const l of lines) {
        const a = l.dataset.a, b = l.dataset.b, on = ids.has(a) && ids.has(b);
        l.classList.toggle("off", !on);
        if (!on) continue;
        const u = pos.get(a), v = pos.get(b);
        l.setAttribute("x1", u.x.toFixed(1)); l.setAttribute("y1", u.y.toFixed(1)); l.setAttribute("x2", v.x.toFixed(1)); l.setAttribute("y2", v.y.toFixed(1));
      }
      // El nombre de cada isla lleva un diamante chico: el acento rítmico del patrón de la marca.
      islas.replaceChildren(...islands(vis, sub).filter((g) => g.name).map((g) => {
        const pts = g.ids.map((id) => pos.get(id)), x = Math.min(W - 40, Math.max(40, pts.reduce((t, q) => t + q.x, 0) / pts.length)), y = Math.max(14, Math.min(...pts.map((q) => q.y)) - 20);
        const t = s("text", { class: "isla", x: x.toFixed(1), y: y.toFixed(1), "text-anchor": "middle" });
        t.textContent = g.name;
        const w = g.name.length * 3.6 + 12;
        return s("g", { class: "isla-g", "data-ids": g.ids.join(" ") }, s("rect", { class: "isla-dia", x: (x - w - 3).toFixed(1), y: (y - 7).toFixed(1), width: 6, height: 6 }), t);
      }));
      light(memSel);
    };
    clearTimeout(redraw);
    if (!animate || reducedMotion()) { net.classList.remove("moving"); draw(); return; }
    net.classList.add("moving");
    redraw = setTimeout(() => { draw(); net.classList.remove("moving"); }, motion("smooth").duration * 0.6);
  }

  const card = h("div", { class: "mem-card", "aria-live": "polite" });
  // Todos los recuerdos en una lista, con buscador: la red se lee, la lista se recorre.
  const list = h("div", { class: "rows mem-list" });
  const none = h("p", { class: "row-sub", hidden: true }, "No encontré nada con eso.");
  const q = h("input", { type: "search", class: "input mem-q", placeholder: "Buscar en tus recuerdos", "aria-label": "Buscar en tus recuerdos", autocomplete: "off", onInput: () => paintList() });
  function paintList() {
    const t = q.value.trim().toLowerCase();
    const items = shown().filter((m) => !t || m.text.toLowerCase().includes(t) || m.source.toLowerCase().includes(t));
    list.replaceChildren(...items.map((m) => h("button", { type: "button", class: "mem-row", "aria-haspopup": "dialog", "aria-current": m.id === memSel ? "true" : null, dataset: { mem: m.id }, onClick: () => open(m.id) },
      h("i", { class: `mem-dot${memInferred(m) ? " inf" : ""}`, "aria-hidden": "true", style: { "--c": `var(--m-${m.mode})` } }),
      h("span", { class: "mem-row-main" }, h("span", { class: "row-title" }, m.text), h("span", { class: "row-sub" }, `${label(m)} · ${TYPES[m.type]}`)))));
    none.hidden = items.length > 0;
  }
  /** Muestra un recuerdo en la tarjeta. `how`: "quiet" (sin moverse), "fade" o "rise". */
  function select(id, how = "rise") {
    memSel = id;
    light(id);
    // Los vínculos de la tarjeta son los que se ven en la red: con un filtro, solo los de ese tipo.
    const vis = new Set(shown().map((x) => x.id)), m = all.find((x) => x.id === id), rel = near(id).filter((r) => vis.has(r.m.id));
    const refocus = card.contains(document.activeElement);
    // Lo vinculado se ramifica desde el recuerdo, con la forma de la bifurcación de la marca.
    const relList = rel.length ? h("div", { class: "rel" }, rel.slice(0, 5).map((r) =>
      h("button", { class: "rel-row", onClick: () => select(r.m.id) }, h("i", { class: "branch", "aria-hidden": "true" }), h("span", { class: "why" }, r.why), h("span", { class: "rel-text" }, r.m.text)))) : null;
    card.replaceChildren(...[
      h("div", { class: "eyebrow" }, label(m)),
      h("p", { class: `quote${memInferred(m) ? " inf" : ""}` }, `«${m.text}»`),
      h("p", { class: "row-sub" }, memSource(m)),
      relList,
      h("div", { class: "acts" },
        h("button", { class: "link-btn", style: { color: "var(--ink-soft)" }, "aria-haspopup": "dialog", onClick: () => open(m.id) }, "Corregir u olvidar"),
        memInferred(m) ? h("button", { class: "link-btn", onClick: (e) => {
          const mark = (on) => {
            m.confirmed = on; update(() => {}, { silent: true });
            nodes.get(m.id)?.classList.toggle("inf", !on);
            if (memSel !== m.id) return;
            card.querySelector(".quote")?.classList.toggle("inf", !on);
            card.querySelector(".eyebrow").textContent = label(m);
            e.target.style.visibility = on ? "hidden" : "";
          };
          mark(true); haptic();
          toast("Confirmado.", { label: "Deshacer", run: () => mark(false) });
        } }, "Es así") : null),
    ].filter(Boolean));
    if (how !== "quiet") {
      card.classList.remove("rise", "fade-in");
      void card.offsetWidth;
      appear(card, 0, { fade: how === "fade" });
      if (how === "rise" && relList) staggerIn(relList, { fade: true });
    }
    for (const row of list.children) row.toggleAttribute("aria-current", row.dataset.mem === id);
    if (refocus) (card.querySelector(".rel-row") || nodes.get(id))?.focus({ preventScroll: true });
  }

  /** Tocar un nodo: se encienden sus vínculos y el nodo viaja hasta su hoja. */
  function open(id) {
    const m = all.find((x) => x.id === id), g = nodes.get(id);
    if (!m || !g) return;
    if (memSel !== id) select(id, "quiet");
    const r = g.querySelector(".hit").getBoundingClientRect(), k = net.getBoundingClientRect().width / W;
    // Si el nodo no está a la vista (filtrado o fuera del scroll), la hoja entra sola.
    const vp = document.documentElement.classList.contains("framed") ? net.closest("main")?.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    if (!r.width || !vp || r.bottom < vp.top || r.top > vp.bottom) { memorySheet(m); return; }
    memorySheet(m, { from: { x: r.left + r.width / 2, y: r.top + r.height / 2, size: 10 * 1.7 * k, color: getComputedStyle(g.querySelector(".p")).fill } });
  }

  // Los tipos no cambian de pantalla: la red se reacomoda con lo que corresponde.
  // Hay dos lugares para elegir: las pestañas de la banda (móvil) y el rincón (marco).
  const tabs = seg(MEM_TABS, memFilter, (id) => setFilter(id), { label: "Mostrar por tipo", cls: "tabs" });
  const corner = uix.cornerChips({ title: "Mostrar", chips: MEM_TABS.map(([id, l]) => ({ label: l, pressed: memFilter === id, onClick: () => setFilter(id) })) });
  function setFilter(id) {
    if (memFilter === id) return;
    memFilter = id;
    const at = MEM_TABS.findIndex(([x]) => x === id);
    tabs.style.setProperty("--i", at);
    tabs.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(i === at)));
    corner.querySelectorAll(".cchip").forEach((b, i) => b.setAttribute("aria-pressed", String(i === at)));
    place(true);
    paintList();
    if (!shown().some((m) => m.id === memSel)) select(shown()[0].id, "fade");
    else select(memSel, "quiet");
  }
  /** Un tema del abanico: muestra su recuerdo más nuevo y lleva la red a la vista. */
  function topic(ids) {
    if (!ids?.length) return;
    if (memFilter !== "todo") setFilter("todo");
    const first = all.find((m) => ids.includes(m.id));
    if (first) select(first.id);
    net.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }
  Object.assign(memLive, { open, topic });

  place(false);
  paintList();
  select(memSel, "quiet");
  // La lista de abajo entra escalonada con la pantalla (una sola lista por pantalla),
  // no en cada repintado: si la red ya estaba, no se vuelve a animar.
  if (entering) staggerIn(list);

  // Huecos del marco: rincón = filtros; pila = lo más reciente; abanico = temas.
  app.slots.corner(corner);
  // La pila no repite la lista: son atajos a lo que se hace con la memoria desde otro lado.
  const paused = state.settings.memoryPaused;
  app.slots.stack({ key: "mem-atajos", label: "Con tu memoria", cards: [
    { id: "contar", meta: "Chat", title: "Contame algo nuevo", sub: "Lo importante de cada charla lo guardo acá.", onClick: () => app.go("#/chat/nuevo") },
    { id: "pausa", meta: "Tú", title: paused ? "Memoria en pausa" : "Pausar o exportar", sub: paused ? "No guardo nada nuevo. Reactivala desde Tú." : "Tus datos se manejan desde Tú.", onClick: () => app.go("#/tu") },
    { id: "voz", meta: "Voz", title: "Preguntame en voz alta", sub: "«¿Qué sabés de mi tesis?»", onClick: () => app.openVoice() },
  ] });
  const temas = islands(all, links).filter((g) => g.name).sort((p, q) => q.ids.length - p.ids.length).slice(0, 4);
  app.slots.fan({ title: "Temas", action: { label: "Contarle algo a Ynara", icon: "dialogo", onClick: () => app.go("#/chat/nuevo") },
    cards: temas.map((g) => ({ title: g.name, sub: `${g.ids.length} recuerdos`, onClick: () => memLive.topic?.(g.ids) })) });

  // La red vive en una banda de marca: Noche profundo con el tinte del modo y la trama de la red.
  // Se teje solo la primera vez de la sesión (la coreografía no se repite en cada visita).
  const band = h("div", { class: `red-wrap mem-band${entering && !memWoven ? " weave" : ""}` }, uix.redPattern({ density: "dispersa", cls: "mem-tex" }), tabs, net);
  if (entering) memWoven = true;
  // Composición propia: en escritorio ancho, la red grande a la izquierda y la tarjeta del
  // recuerdo al costado (queda a la vista mientras se recorre la lista de abajo).
  const all2 = block("Todos tus recuerdos", q, list, none);
  all2.classList.add("mem-all");
  return h("div", { class: "col duo mem-view" }, title, band, card, all2);
}

/* ───────── Tú ───────── */
const setRow = (title, sub, control) => h("div", { class: "set" }, h("div", null, h("div", { class: "row-title" }, title), sub ? h("div", { class: "row-sub" }, sub) : null), control);
/** Selector de opciones con un marcador que se desliza con resorte. No reconstruye nada:
    cambia en el lugar y avisa. `cls: "tabs"` lo vuelve las pestañas de Memoria. */
function seg(options, value, onPick, { label, cls = "seg" } = {}) {
  const at = Math.max(0, options.findIndex(([id]) => id === value));
  const box = h("div", { class: cls, role: "group", "aria-label": label, style: { "--n": options.length, "--i": at } });
  const btns = options.map(([id, text], i) => h("button", { type: "button", "aria-pressed": String(i === at), onClick: () => {
    if (btns[i].getAttribute("aria-pressed") === "true") return;
    for (const b of btns) b.setAttribute("aria-pressed", String(b === btns[i]));
    box.style.setProperty("--i", i);
    haptic();
    onPick(id);
  } }, text));
  box.append(h("i", { class: "seg-ind", "aria-hidden": "true" }), ...btns);
  return box;
}
function toggle(checked, label, onChange) {
  const b = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(checked), "aria-label": label, onClick: () => { const v = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(v)); haptic(); onChange(v); } });
  return b;
}
/** Guarda una preferencia sin reconstruir la pantalla: el control ya cambió en el lugar. */
function setPref(key, value, rebuild) {
  update((st) => { st.settings[key] = value; }, { silent: !rebuild });
  if (!rebuild) { applyPrefs(); refreshField(); }
}

const THEMES = [["light", "Marfil"], ["dark", "Noche"], ["system", "Sistema"]];
const SIZES = [["sm", "Chico"], ["md", "Normal"], ["lg", "Grande"]];
const tuExport = () => { exportData(); toast("Descarga lista."); };
// Borrar todo se confirma en la hoja, con la salida segura a mano.
const tuReset = () => {
  const text = h("p", { class: "muted" }, "Se borran conversaciones, agenda, pendientes y memoria de esta demo. No se puede deshacer.");
  return labelSheet(sheet({
    eyebrow: "Tus datos",
    title: "¿Borrar todo?",
    body: () => text,
    foot: (close) => [
      h("button", { class: "btn btn-ghost", onClick: close }, "Cancelar"),
      h("button", { class: "btn btn-danger", onClick: () => { close(); reset(); } }, "Borrar todo"),
    ],
  }), text);
};

export function tuView() {
  const st = state.settings;
  // Sin nombre (se saltó la bienvenida): titular neutro y el campo invita a completarlo.
  const nombre = (state.user.name || "").trim();
  const name = h("input", { class: "input", value: nombre, placeholder: "¿Cómo te llamo?", "aria-label": "Tu nombre", maxlength: 24, autocomplete: "given-name", onChange: (e) => { const v = e.target.value.trim(); if (v && v !== state.user.name) update((x) => { x.user.name = v; }); } });
  const voices = spanishVoices(), support = voiceSupport();
  const voiceName = () => voices.find((v) => v.name === st.voice)?.name.replace(/Microsoft |Google /, "") || "Automática";
  const fmtRate = (r) => `${(+r).toFixed(2).replace(".", ",")}×`;
  const voiceSub = () => `${voiceName()} · ${fmtRate(st.rate)}`;
  const voiceRow = setRow("Voz de Ynara", voiceSub(), h("button", { class: "btn btn-ghost btn-sm", "aria-haspopup": "dialog", onClick: () => voiceSheet() }, "Ajustar"));
  const paintVoice = () => { voiceRow.querySelector(".row-sub").textContent = voiceSub(); };

  // Lo que se toca poco vive en la hoja: qué voz, a qué velocidad y si lee el chat.
  function voiceSheet() {
    const rate = h("div", { class: "row-sub tnum" }, fmtRate(st.rate));
    labelSheet(sheet({
      eyebrow: "Voz",
      title: "Cómo sueno",
      body: () => h("div", { class: "rows" },
        voices.length ? setRow("Voz", null, h("select", { class: "input", "aria-label": "Voz de Ynara", onChange: (e) => { setPref("voice", e.target.value); paintVoice(); } },
          h("option", { value: "" }, "Automática"), voices.map((v) => h("option", { value: v.name, selected: v.name === st.voice }, v.name.replace(/Microsoft |Google /, ""))))) : null,
        h("div", { class: "set" }, h("div", null, h("div", { class: "row-title" }, "Velocidad"), rate),
          h("input", { type: "range", min: 0.8, max: 1.3, step: 0.05, value: st.rate, "aria-label": "Velocidad de la voz", onInput: (e) => { rate.textContent = fmtRate(e.target.value); }, onChange: (e) => { setPref("rate", +e.target.value); paintVoice(); } })),
        setRow("Leer las respuestas del chat", null, toggle(st.speakReplies, "Leer las respuestas del chat", (v) => setPref("speakReplies", v))),
        support.tts ? setRow("Probar la voz", null, h("button", { class: "btn btn-ghost btn-sm", onClick: () => speak(state.user.name?.trim() ? `Hola, ${state.user.name.trim()}. Así sueno.` : "Hola. Así sueno.") }, "Escuchar")) : null),
      foot: (close) => [h("button", { class: "btn btn-primary", onClick: close }, "Listo")],
    }));
  }

  // Marfil y Noche se funden. La pantalla se rehace dentro de la transición (el logo
  // cambia de variante), así que el marcador viaja con nombre y el foco vuelve a su lugar.
  const pickTheme = (v) => {
    const had = themeSeg.contains(document.activeElement);
    vtName(themeSeg.querySelector(".seg-ind"), "tu-theme");
    document.documentElement.classList.add("theme-vt");
    const vt = viewTransition(() => {
      update((x) => { x.settings.theme = v; });
      vtName(document.querySelector('.seg[aria-label="Tema"] .seg-ind'), "tu-theme");
    });
    vt.updateCallbackDone.then(() => { if (had) document.querySelector('.seg[aria-label="Tema"] [aria-pressed="true"]')?.focus({ preventScroll: true }); });
    vt.finished.then(() => document.documentElement.classList.remove("theme-vt"));
  };
  const themeSeg = seg(THEMES, st.theme, pickTheme, { label: "Tema" });

  // Todos los ajustes viven en el panel, en todos los anchos. La columna de escritorio
  // lleva atajos que no reemplazan nada de acá (y nunca una acción que borra).
  const now = Date.now(), week = state.events.filter((e) => e.start >= now && e.start < now + 7 * 864e5).length;
  app.slots.corner(null);
  app.slots.stack({ key: "tu-atajos", label: "Lo tuyo en Ynara", cards: [
    { id: "memoria", meta: "Memoria", title: `${state.memories.length} ${state.memories.length === 1 ? "recuerdo" : "recuerdos"}`, sub: "Lo que sé de vos, conectado.", onClick: () => app.go("#/memoria") },
    { id: "agenda", meta: "Agenda", title: week ? `${week} ${week === 1 ? "evento" : "eventos"} esta semana` : "Semana libre", sub: "Lo que viene, en orden.", onClick: () => app.go("#/agenda") },
    { id: "voz", meta: "Voz", title: "Probá cómo sueno", sub: "Tocá y hablame.", onClick: () => app.openVoice() },
  ] });

  // La cabecera es una superficie de marca: la insignia del isotipo y tu nombre.
  const hero = uix.brandSurface([
    h("span", { class: "tu-badge", "aria-hidden": "true" }, uix.logo(28, "mono")),
    h("div", { class: "tu-hero-txt" }, rise(nombre || "Tu cuenta"), h("p", { class: "eyebrow" }, nombre ? "Demo con datos de ejemplo" : "Contame cómo te llamás y te saludo por tu nombre.")),
  ], { cls: "tu-hero" });

  // En escritorio ancho, los grupos van en dos columnas debajo de la cabecera de marca.
  return h("div", { class: "duo tu-view" },
    h("div", { class: "duo-full" }, hero),
    h("div", { class: "duo-main" },
    block("Cuenta", h("div", { class: "rows" }, setRow("Nombre", nombre ? null : "Todavía no me lo dijiste.", name))),
    block("Apariencia", h("div", { class: "rows" },
      setRow("Tema", null, themeSeg),
      setRow("Texto", null, seg(SIZES, st.textSize, (v) => setPref("textSize", v), { label: "Tamaño del texto" })),
      setRow("Movimiento", null, seg([["auto", "Auto"], ["on", "Siempre"], ["off", "Menos"]], st.motion, (v) => setPref("motion", v), { label: "Movimiento" }))))),
    h("div", { class: "duo-side" },
    block("Voz", h("div", { class: "rows" },
      voiceRow,
      setRow("Manos libres", "Después de responder, vuelvo a escuchar.", toggle(st.handsFree, "Manos libres", (v) => setPref("handsFree", v))))),
    block("Tus datos", h("div", { class: "rows" },
      setRow("Pausar la memoria", "Mientras esté en pausa, no guardo nada nuevo.", toggle(st.memoryPaused, "Pausar la memoria", (v) => setPref("memoryPaused", v))),
      setRow("Exportar", "Todo, en un archivo JSON.", h("button", { class: "btn btn-ghost btn-sm", onClick: tuExport }, "Exportar")),
      setRow("Borrar todo", "Reinicia la demo.", h("button", { class: "btn btn-danger btn-sm", "aria-haspopup": "dialog", onClick: tuReset }, "Borrar"))),
      h("p", { class: "note", style: { marginTop: "16px" } }, "Ynara es una inteligencia artificial: no es una persona ni reemplaza a un profesional. En esta demo nada sale de tu navegador, salvo el audio si usás el micrófono."))));
}
