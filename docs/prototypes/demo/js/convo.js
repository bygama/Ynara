// Conversación compartida por el chat y el modo voz: crea sesiones, envía
// turnos y dibuja las tarjetas de acción y las citas de memoria.

import { state, update, setMode, reducedMotion } from "./state.js";
import { respond, undoCard } from "./brain.js";
import { MODE } from "./data.js";
import { h, icon, toast, uid, hhmm, dayDiff, cap, relDia, haceCuanto } from "./ui.js";
import { refreshField } from "./field.js";

export function activeChat() {
  return state.chats.find((c) => c.id === state.activeChat) || null;
}

/** Crea una charla. Se llama recién con el primer mensaje; de paso se van las vacías
    que hayan quedado de antes, así el historial no acumula «Nueva conversación». */
export function newChat() {
  // Un modo elegido a mano fuera de una charla (settings.modeAuto = false, lo pone el
  // selector en main.js) vale desde la primera respuesta; con «Auto», queda libre.
  const lock = state.settings.modeAuto === false ? state.mode : null;
  const chat = { id: uid(), title: "Nueva conversación", mode: state.mode, modeLock: lock, updated: Date.now(), messages: [] };
  update((s) => { s.chats = s.chats.filter((c) => c.messages.length); s.chats.unshift(chat); s.activeChat = chat.id; }, { silent: true });
  return chat;
}

/* ── El modo de la charla ──
   Ynara cambia de modo sola mientras la persona no eligió uno. Si en esta charla
   lo eligió a mano (el selector, la paleta), ese modo se respeta: la charla queda
   «fijada» (chat.modeLock) y las respuestas ya no lo pisan. «Auto» en el selector
   (main.js) la vuelve a dejar libre; afuera de una charla vale settings.modeAuto. */
let autoSwitch = false;
addEventListener("ynara:modo", () => {
  if (autoSwitch) return;
  const c = activeChat();
  if (c && c.messages.length && location.hash.startsWith("#/chat")) update((s) => { const x = s.chats.find((y) => y.id === c.id); if (x) x.modeLock = s.mode; }, { silent: true });
});
function switchMode(id) {
  autoSwitch = true;
  try { setMode(id, { silent: true }); } finally { autoSwitch = false; }
  refreshField();
  // El cambio fue silencioso (sin re-render): se actualizan los chips de modo a mano.
  for (const b of document.querySelectorAll(".mode-chip b")) b.textContent = MODE[id].label;
}

/** Envía un turno. Devuelve { chat, user, ai }; el mensaje `ai` trae `fresh` para animarlo una vez. */
export function sendTurn(text, via = "texto") {
  const chat = activeChat() || newChat();
  const user = { id: uid(), role: "user", text: text.trim(), via };
  const res = respond(text, { chat: chat.messages.length ? chat.title : "" });
  const ai = { id: uid(), role: "ai", mode: res.mode, text: res.text, cards: res.cards, cites: res.cites, via };
  const prevMode = state.mode;
  update((s) => {
    const c = s.chats.find((x) => x.id === chat.id);
    c.messages.push(user, ai);
    c.updated = Date.now();
    c.mode = c.modeLock || res.mode;
    if (c.title === "Nueva conversación") {
      // El título conserva los signos de pregunta; solo se va el punto o la exclamación del final.
      const clean = text.trim().replace(/[.!¡]+$/g, "").replace(/^¡/, "");
      c.title = cap(clean.length > 40 ? `${clean.slice(0, 40).replace(/\s+\S*$/, "")}…` : clean);
    }
    s.chats.sort((a, b) => b.updated - a.updated);
  }, { silent: true });
  if (res.mode !== prevMode && !chat.modeLock) {
    switchMode(res.mode);
    ai.switched = prevMode;
  }
  ai.fresh = true;
  return { chat, user, ai };
}

const KIND = {
  event: { label: "Evento creado", ico: "agenda", go: "#/agenda", goLabel: "Ver agenda" },
  reminder: { label: "Recordatorio", ico: "recordatorio", go: "#/hoy", goLabel: "Ver" },
  task: { label: "Pendiente sumado", ico: "check", go: "#/hoy", goLabel: "Ver en Hoy" },
  memory: { label: "Nuevo recuerdo", ico: "memoria", go: "#/memoria", goLabel: "Ver memoria" },
};

/** Adónde lleva «Ver…»: el evento, al día de la Agenda; el recordatorio, a Hoy si es de
    hoy (Hoy los muestra en el hilo) y si no, al día de la Agenda. La fecha sale del dato. */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function cardHref(card) {
  const k = KIND[card.kind];
  const when = card.kind === "event" ? state.events.find((e) => e.id === card.ref)?.start
    : card.kind === "reminder" ? state.reminders.find((r) => r.id === card.ref)?.when : null;
  const t = when ?? card.at;
  if (t == null || (card.kind !== "event" && card.kind !== "reminder")) return k.go;
  const d = new Date(t);
  if (card.kind === "reminder" && dayDiff(d, new Date()) === 0) return "#/hoy";
  return `#/agenda/${ymd(d)}`;
}

/** Tarjeta de acción: dice qué se hizo, enlaza a la entidad y permite deshacer.
    `fresh`: recién hecha, se estampa una vez con el resorte rápido. */
export function renderCard(card, { compact = false, onNavigate, fresh = false, demo = false } = {}) {
  if (card.kind === "help") {
    return h("div", { class: "help-card", role: "note" },
      h("b", null, "No estás solo"),
      h("p", null, "Si estás en peligro ahora, llamá al servicio de emergencias de tu zona o pedile a alguien de confianza que se quede con vos."),
      h("p", { class: "muted", style: { fontSize: "var(--fs-xs)" } }, "En el producto real, acá van las líneas de ayuda de tu país, verificadas con fuentes oficiales."));
  }
  if (card.kind === "agenda") {
    const day = new Date(card.day);
    let list = state.events.filter((e) => dayDiff(new Date(e.start), day) === 0).sort((a, b) => a.start - b.start);
    // Hoy se muestra lo que queda (lo mismo que cuenta la respuesta); otro día, todo.
    if (dayDiff(day, new Date()) === 0) {
      const upcoming = list.filter((e) => e.start + e.dur * 6e4 > Date.now());
      list = upcoming.length ? upcoming : list.slice(-3);
    }
    // En la pantalla de voz entra poco: tres, y cuántos más hay.
    const more = compact ? Math.max(0, list.length - 3) : 0;
    if (compact) list = list.slice(0, 3);
    // El día como hilo: los nodos van unidos, como en Hoy y en la Agenda.
    return h("div", { class: "act-list" }, list.map((e) =>
      h("div", { class: "tl-item", style: { "--c": `var(--m-${e.mode})` } },
        h("span", { class: "tl-time tnum" }, hhmm(new Date(e.start))),
        h("span", { class: "tl-dot" }),
        h("span", null, h("div", { class: "tl-title" }, e.title), e.place ? h("div", { class: "tl-sub" }, e.place) : null))),
      more ? h("div", { class: "tl-more" }, more === 1 ? "Y una más." : `Y ${more} más.`) : null);
  }
  const go = cardHref(card);
  const k = { ...KIND[card.kind], go, ...(card.kind === "reminder" ? { goLabel: go === "#/hoy" ? "Ver en Hoy" : "Ver en la agenda" } : {}) };
  const kind = h("div", { class: "act-kind", "aria-live": "polite" }, card.undone ? "Deshecho" : k.label);
  const el = h("div", { class: `act${card.undone ? " undone" : ""}`, tabindex: "-1" },
    h("span", { class: "act-ico" }, icon(k.ico, 20)),
    h("div", null,
      kind,
      h("div", { class: "act-title" }, h("span", null, card.title)),
      h("div", { class: "act-sub" }, card.sub)));
  // En la demo guiada no se hizo nada de verdad: sin deshacer ni enlaces.
  if (demo) { kind.textContent = `${k.label} · ejemplo`; return el; }
  if (!card.undone) {
    const btns = h("div", { class: "act-btns" });
    if (!compact) btns.append(h("a", { class: "btn btn-quiet btn-sm", href: k.go, onClick: () => onNavigate?.() }, k.goLabel));
    btns.append(h("button", { class: "btn btn-quiet btn-sm", onClick: () => {
      if (!undoCard(card)) { toast("Ya no estaba: no hubo nada para deshacer."); return; }
      card.undone = true;
      update(() => {}, { silent: true });
      // En el lugar: el título se tacha y la tarjeta se apaga. La etiqueta lo dice
      // (aria-live), así que no hace falta un aviso que repita «Deshecho».
      const hadFocus = btns.contains(document.activeElement);
      el.classList.add("undone");
      kind.textContent = "Deshecho";
      btns.remove();
      if (hadFocus) el.focus({ preventScroll: true });
    } }, icon("deshacer", 15), "Deshacer"));
    el.append(btns);
  }
  if (fresh && !reducedMotion()) {
    el.classList.add("stamp");
    el.addEventListener("animationend", function off(e) { if (e.target !== el) return; el.classList.remove("stamp"); el.removeEventListener("animationend", off); });
  }
  return el;
}

/** Chips con los recuerdos usados en la respuesta (origen visible). */
export function renderCites(ids, onOpen, { text = "" } = {}) {
  const found = (ids || []).map((id) => state.memories.find((m) => m.id === id)).filter(Boolean);
  if (!found.length) return null;
  // Plegado por defecto: una línea que dice que hubo memoria, y se abre para ver cuál.
  // Si la respuesta ya dice el recuerdo, la fila no lo repite: muestra de dónde salió
  // (cómo lo supe), que distingue dos recuerdos de la misma charla.
  const said = (m) => text.toLowerCase().includes(m.text.slice(1, -1).toLowerCase());
  const list = h("div", { class: "why-list", hidden: true }, found.map((m) =>
    h("button", { class: "rel-row", onClick: () => onOpen(m) }, h("span", { class: "why" }, cap(haceCuanto(new Date(m.date)))), h("span", { class: "rel-text" }, said(m) ? m.source : m.text))));
  const btn = h("button", { class: "why-btn", "aria-expanded": "false", onClick: () => { const open = list.hidden; list.hidden = !open; btn.setAttribute("aria-expanded", String(open)); } },
    h("span", { class: "dia", "aria-hidden": "true" }), found.length === 1 ? "Usé un recuerdo" : `Usé ${found.length} recuerdos`);
  return h("div", { class: "why-wrap" }, btn, list);
}

/** «Pasé a modo X», con la vuelta al modo anterior a un toque (que además fija la charla). */
export function modeNote(msg) {
  if (!msg.switched) return null;
  const back = MODE[msg.switched];
  // Sin marca propia: el diamante del mensaje ya está al lado.
  const note = h("div", { class: "mode-note" }, h("span", null, `Pasé a modo ${MODE[msg.mode].label} para esto.`));
  if (back && !msg.reverted) note.append(" ", h("button", { type: "button", class: "link-btn", onClick: (e) => {
    const c = activeChat();
    msg.reverted = true;
    if (c) update((s) => { const x = s.chats.find((y) => y.id === c.id); if (x) { x.modeLock = back.id; x.mode = back.id; } }, { silent: true });
    switchMode(back.id);
    e.currentTarget.replaceWith(h("span", null, `Seguimos en ${back.label}.`));
  } }, `Volver a ${back.label}`));
  return note;
}

export const chatSubtitle = (c) => `${MODE[c.mode]?.label || ""} · ${cap(relDia(new Date(c.updated)))}`;
