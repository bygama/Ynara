// Chat: campo de texto primero, respuesta editorial sin burbuja, streaming,
// tarjetas de acción dentro de la conversación y origen visible de la memoria.
//
// La respuesta se arma entera desde el principio (con su lista y sus negritas) y
// se revela palabra por palabra: el alto ya está reservado, nada salta al terminar.
// Mientras «escribe», el diamante del mensaje está en «pensando». Se salta con el
// botón de enviar (pasa a «Mostrar todo»), con Escape o tocando la respuesta.
// Con «menos movimiento» la respuesta aparece entera.

import { app } from "./app.js";
import { state, update, reducedMotion } from "./state.js";
import { MODE, PROMPTS } from "./data.js";
import { sendTurn, renderCard, renderCites, modeNote, newChat, chatSubtitle } from "./convo.js";
import { memorySheet } from "./views.js";
import { speak, stopSpeaking } from "./voice.js";
import { h, icon, diamond, rich, plain, toast, sheet, flash, waves, haceCuanto, cap } from "./ui.js";
import { setOrb } from "./field.js";
import { split, sfx, haptic, appear, staggerIn } from "./micro.js";

let streaming = null; // { stop() } mientras Ynara "escribe"

/** Parte los textos de la respuesta en palabras (spans) sin tocar su estructura. */
function tokenize(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const toks = [];
  for (const node of nodes) {
    const frag = document.createDocumentFragment();
    for (const part of node.data.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) { frag.append(part); continue; }
      const s = h("span", { class: "tok" }, part);
      toks.push(s); frag.append(s);
    }
    node.replaceWith(frag);
  }
  return toks;
}

function aiMessage(msg, thread) {
  const dia = diamond({ size: 28, state: "rest" });
  const body = h("div", { class: "msg-body" });
  const el = h("article", { class: "msg ai", "aria-label": "Ynara" }, dia, body);
  const prose = rich(msg.text);
  if (msg.via === "voz") body.append(h("span", { class: "via" }, icon("mic"), "Dicho por voz"));
  const note = modeNote(msg);
  if (note) body.append(note);
  body.append(prose);

  // Lo que viene después del texto: tarjetas, «Usé N recuerdos» y herramientas.
  const extras = (fresh) => {
    const cards = (msg.cards || []).map((c) => renderCard(c, { fresh }));
    const cites = renderCites(msg.cites, memorySheet, { text: msg.text });
    const tl = tools(msg);
    body.append(...cards, cites || "", tl);
    if (fresh) { if (cites) appear(cites, 0, { fade: true }); appear(tl, 0, { fade: true }); }
  };

  const fresh = !!msg.fresh;
  delete msg.fresh;
  if (!fresh) { extras(false); return el; }
  update(() => {}, { silent: true }); // ya no es nuevo: un repintado no lo vuelve a escribir

  if (reducedMotion()) {
    extras(false);
    if (state.settings.speakReplies) speak(msg.text);
    return el;
  }

  // Streaming simulado: pensar un instante y después palabra por palabra.
  const toks = tokenize(prose);
  el.classList.add("writing");
  dia.setState("thinking");
  setOrb({ state: "thinking" });
  let i = 0, timer = 0, stopped = false;
  const done = () => {
    if (stopped) return;
    stopped = true; clearTimeout(timer); streaming = null;
    setOrb({ state: "idle" });
    dia.setState("rest");
    el.classList.remove("writing");
    el.removeEventListener("click", skip);
    extras(true);
    reveal(thread, el);
    refreshComposer();
    if (state.settings.speakReplies) speak(msg.text);
  };
  const step = () => {
    if (stopped) return;
    const t = toks[i++];
    if (t) { t.classList.add("on"); t.closest("li")?.classList.add("on"); reveal(thread, t); }
    if (i >= toks.length) done(); else timer = setTimeout(step, 14 + Math.random() * 30);
  };
  // Tocar la respuesta mientras se escribe la muestra entera (no si se está seleccionando texto).
  const skip = () => { if (!getSelection()?.toString()) done(); };
  el.addEventListener("click", skip);
  timer = setTimeout(step, 520);
  streaming = { stop: done };
  return el;
}

function tools(msg) {
  const fb = (val, ico, label) => h("button", { class: "icon-btn sm", "aria-label": label, title: label, "aria-pressed": String(msg.feedback === val), onClick: (e) => {
    msg.feedback = msg.feedback === val ? null : val;
    update(() => {}, { silent: true });
    for (const b of e.currentTarget.parentElement.querySelectorAll("[data-fb]")) b.setAttribute("aria-pressed", String(b.dataset.fb === msg.feedback));
    haptic(); sfx("tick");
    if (msg.feedback) toast(val === "up" ? "Gracias, me sirve saberlo." : "Gracias. Lo tomo para mejorar.");
  }, dataset: { fb: val } }, icon(ico, 17));
  return h("div", { class: "msg-tools" },
    h("button", { class: "icon-btn sm", "aria-label": "Copiar", title: "Copiar", onClick: (e) => { const b = e.currentTarget; navigator.clipboard?.writeText(plain(msg.text)).then(() => { flash(b); sfx("ok"); }, () => toast("No pude copiar.")); } }, icon("copiar", 17)),
    h("button", { class: "icon-btn sm", "aria-label": "Escuchar", title: "Escuchar", onClick: () => { stopSpeaking(); speak(msg.text); } }, icon("play", 17)),
    fb("up", "util", "Me sirvió"),
    fb("down", "noutil", "No me sirvió"));
}

function userMessage(msg) {
  return h("article", { class: "msg user", "aria-label": "Vos" },
    h("div", { class: "bubble" }, msg.text),
    msg.via === "voz" ? h("span", { class: "via" }, icon("mic"), "Por voz") : null);
}

// Pegado abajo mientras la persona no suba. Subir (el scroll baja) lo despega;
// volver al fondo lo pega otra vez. El scroll propio siempre baja, así que no despega.
let pinned = true;
/** Mantiene a la vista lo último que apareció (la palabra o el mensaje), sin saltar al fondo reservado. */
// Mide una vez por cuadro como mucho y, cuando la palabra llega al borde, avanza un
// tercio de la vista de una vez (suave), en lugar de saltar renglón por renglón.
let revealRaf = 0, revealEl = null;
function reveal(thread, el) {
  revealEl = el;
  if (revealRaf) return;
  revealRaf = requestAnimationFrame(() => {
    revealRaf = 0;
    const target = revealEl; revealEl = null;
    if (!pinned || !target?.isConnected) return;
    const r = target.getBoundingClientRect(), t = thread.getBoundingClientRect();
    // Lo visible termina arriba del compositor (el hilo tiene ese aire abajo).
    const floor = parseFloat(getComputedStyle(thread).paddingBottom) || 0;
    const over = r.bottom - (t.bottom - floor - 16);
    if (over <= 0) return;
    const top = Math.min(thread.scrollHeight - thread.clientHeight, thread.scrollTop + over + thread.clientHeight / 3);
    thread.scrollTo({ top, behavior: reducedMotion() ? "auto" : "smooth" });
  });
}

let refreshComposer = () => {};

/* ── Huecos del marco (≥ 1180 px; ver «API compartida — segunda vuelta») ──
   Pila: las conversaciones recientes, con la activa adelante (en superficie de marca).
   Abanico: recuerdos del tema de la charla que todavía no se usaron (los usados ya
   están en «Usé N recuerdos»: no se repiten). El rincón queda en null: el compositor
   ocupa ese lugar. Nada de esto es imprescindible por debajo de 1180 px. */
function fillSlots(chat) {
  const recents = state.chats.filter((c) => c.messages.length);
  const active = chat?.messages.length ? recents.find((c) => c.id === chat.id) : null;
  const list = [...(active ? [active] : []), ...recents.filter((c) => c !== active)].slice(0, 3);
  app.slots.corner(null);
  app.slots.stack(list.length ? {
    key: `chat:${active?.id || "inicio"}`, label: "Conversaciones recientes",
    cards: list.map((c) => ({
      id: c.id, meta: chatSubtitle(c), title: c.title,
      sub: c === active ? "Estás acá" : `${c.messages.length} mensajes`,
      onClick: () => (c === active ? document.querySelector(".composer textarea")?.focus() : app.go(`#/chat/${c.id}`)),
    })),
  } : null);
  const used = new Set((chat?.messages || []).flatMap((m) => m.cites || []));
  const mode = chat?.messages.length ? chat.mode : state.mode;
  const mems = state.memories.filter((m) => m.mode === mode && !used.has(m.id)).slice(0, 4);
  const short = (t) => (t.length > 64 ? `${t.slice(0, 62).replace(/\s+\S*$/, "")}…` : t);
  app.slots.fan(mems.length ? {
    title: "Te puede servir",
    action: { label: "Ver la memoria", icon: "memoria", onClick: () => app.go("#/memoria") },
    cards: mems.map((m) => ({ id: m.id, title: short(m.text), sub: cap(haceCuanto(new Date(m.date))), onClick: () => memorySheet(m) })),
  } : null);
}

function historySheet() {
  const empty = () => h("div", { class: "empty" }, h("b", null, "Sin conversaciones"), "Empezá una y va a aparecer acá.");
  sheet({
    title: "Conversaciones",
    body: (close) => {
      const chats = state.chats.filter((c) => c.messages.length);
      if (!chats.length) return empty();
      const list = h("div", { class: "rows" });
      const box = h("div", null, list);
      list.append(...chats.map((c) => {
        const row = h("div", { class: "row" },
          h("button", { class: "row-main", style: { textAlign: "left" }, onClick: () => { close(); app.go(`#/chat/${c.id}`); } },
            h("div", { class: "row-title" }, c.title), h("div", { class: "row-sub" }, chatSubtitle(c))),
          // Como el resto de los borrados: se borra al toque y el aviso ofrece deshacer.
          h("button", { class: "icon-btn", "aria-label": `Borrar ${c.title}`, title: "Borrar", onClick: () => {
            const open = state.activeChat === c.id && location.hash.startsWith(`#/chat/${c.id}`);
            const at = state.chats.findIndex((x) => x.id === c.id);
            const next = row.nextElementSibling;
            update((s) => { s.chats = s.chats.filter((x) => x.id !== c.id); if (s.activeChat === c.id) s.activeChat = null; }, { silent: true });
            // Se va solo esa fila; el foco pasa a la siguiente (o a la anterior).
            const focusTo = (next || row.previousElementSibling)?.querySelector(".row-main");
            row.remove();
            if (!list.children.length) box.replaceChildren(empty());
            focusTo?.focus();
            // Si era la conversación abierta, se vuelve al inicio del chat.
            if (open) { close(); app.go("#/chat"); app.rerender(); }
            toast("Conversación borrada. Los recuerdos que salieron de ella se conservan.", { label: "Deshacer", run: () => {
              update((s) => { if (!s.chats.some((x) => x.id === c.id)) s.chats.splice(Math.min(at, s.chats.length), 0, c); }, { silent: true });
              if (!box.contains(list)) box.replaceChildren(list);
              if (list.isConnected) list.insertBefore(row, next?.isConnected ? next : null);
              if (open) app.go(`#/chat/${c.id}`); else if (location.hash.startsWith("#/chat") && !list.isConnected) app.rerender();
            } });
          } }, icon("borrar", 16)));
        return row;
      }));
      return box;
    },
  });
}

export function chatView(id) {
  streaming?.stop();
  // «Nueva conversación» no guarda nada hasta el primer mensaje (submit → newChat).
  if (id === "nuevo") { if (state.activeChat) update((s) => { s.activeChat = null; }, { silent: true }); history.replaceState(null, "", "#/chat"); id = null; }
  let chat = id ? state.chats.find((c) => c.id === id) : null;
  if (id && !chat) { history.replaceState(null, "", "#/chat"); }
  if (chat && state.activeChat !== chat.id) update((s) => { s.activeChat = chat.id; }, { silent: true });
  pinned = true;

  const thread = h("div", { class: "thread", tabindex: "0", role: "log", "aria-label": "Conversación" });
  let lastTop = 0;
  thread.addEventListener("scroll", () => {
    const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    if (thread.scrollTop < lastTop - 2) pinned = atBottom;
    else if (atBottom) pinned = true;
    lastTop = thread.scrollTop;
  }, { passive: true });

  const ta = h("textarea", { rows: 1, placeholder: "Escribile a Ynara…", "aria-label": "Mensaje", maxlength: 4000 });
  const sendBtn = h("button", { class: "send", "aria-label": "Enviar", disabled: true }, icon("flecha", 18));
  const autosize = () => { ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`; ta.classList.toggle("is-tall", ta.scrollHeight > 180); };
  let wasBusy = false;
  refreshComposer = () => {
    const busy = !!streaming;
    if (busy !== wasBusy) {
      wasBusy = busy;
      // Mientras escribe, el botón muestra todo de una vez (no corta): la flecha baja.
      const ico = icon(busy ? "chevron" : "flecha", 18);
      ico.classList.add("icon-in");
      sendBtn.replaceChildren(ico);
    }
    sendBtn.setAttribute("aria-label", busy ? "Mostrar la respuesta entera" : "Enviar");
    sendBtn.title = busy ? "Mostrar todo" : "";
    sendBtn.disabled = !busy && !ta.value.trim();
  };

  function paintEmpty() {
    const recents = state.chats.filter((c) => c.messages.length).slice(0, 3);
    // Las sugerencias entran escalonadas al llegar (el titular ya entra por palabra);
    // un repintado del mismo inicio (cambiar el modo, cerrar la voz) no las repite.
    const again = !!document.querySelector(".chat-empty");
    const grid = (again ? (x) => x : staggerIn)(h("div", { class: "prompt-grid" }, PROMPTS.map((p) =>
      h("button", { class: "prompt", onClick: () => submit(p.text) },
        h("small", null, h("span", { class: "dot", style: { background: `var(--m-${p.mode})` } }), p.label), h("span", null, p.text), h("span", { class: "arrow", "aria-hidden": "true" }, icon("flecha", 16))))));
    // Momento de marca: el titular se apoya en las ondas del territorio (siguen al tema).
    thread.replaceChildren(h("div", { class: "chat-empty" },
      h("div", { class: "page-head chat-hero" }, waves({ cls: "chat-hero-waves" }), h("h1", { class: "display" }, split("¿De qué ", ["em", "hablamos?"]))),
      grid,
      recents.length ? h("div", { class: "section" }, h("div", { class: "eyebrow" }, "Seguir una conversación"),
        h("div", { class: "rows" }, recents.map((c) => h("a", { class: "row", href: `#/chat/${c.id}` },
          h("span", { class: "row-main" }, h("span", { class: "row-title" }, c.title), h("div", { class: "row-sub" }, chatSubtitle(c))), h("span", { class: "arrow", "aria-hidden": "true" }, icon("flecha", 16)))))) : null));
  }

  function paintThread() {
    thread.replaceChildren(...chat.messages.map((m) => (m.role === "user" ? userMessage(m) : aiMessage(m, thread))));
    requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  }

  function submit(text) {
    const v = (text ?? ta.value).trim();
    if (!v || streaming) return;
    ta.value = ""; autosize();
    const firstTurn = !chat || !chat.messages.length;
    // Desde el inicio del chat, la primera pregunta abre una conversación nueva
    // (no se suma a la última que quedó activa).
    if (!chat) chat = newChat();
    const { chat: c, user, ai } = sendTurn(v);
    sfx("tick");
    if (firstTurn) {
      chat = state.chats.find((x) => x.id === c.id);
      history.replaceState(null, "", `#/chat/${chat.id}`);
      thread.replaceChildren();
      title.textContent = chat.title;
    }
    pinned = true;
    const u = appear(userMessage(user));
    const a = appear(aiMessage(ai, thread), 35);
    thread.append(u, a);
    modeChip.replaceChildren(h("span", { class: "dot" }), h("b", null, MODE[state.mode].label));
    // La pregunta queda arriba y la respuesta se escribe debajo; si entra entera, se ve el fondo.
    thread.scrollTop += u.getBoundingClientRect().top - thread.getBoundingClientRect().top - 16;
    refreshComposer();
    fillSlots(chat);   // la pila y el abanico siguen a la charla (título nuevo, recuerdos usados)
  }

  ta.addEventListener("input", () => { autosize(); refreshComposer(); });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && streaming) { e.preventDefault(); streaming.stop(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  thread.addEventListener("keydown", (e) => { if (e.key === "Escape" && streaming) { e.preventDefault(); streaming.stop(); } });
  sendBtn.addEventListener("click", () => { if (streaming) streaming.stop(); else submit(); });

  const title = h("h1", null, chat?.messages.length ? chat.title : "");
  const modeChip = h("span", { class: "mode-chip" }, h("span", { class: "dot" }), h("b", null, MODE[state.mode].label));

  if (chat?.messages.length) paintThread(); else paintEmpty();
  fillSlots(chat);

  // El compositor flota sobre el pie del hilo: lo que pasa por debajo se desenfoca y se
  // desvanece (.fade-floor, compartido). Su alto real va a --composer-h, que usan el velo
  // y el aire de abajo del hilo (el último mensaje queda entero arriba del campo).
  const composerWrap = h("div", { class: "composer-wrap" },
    h("i", { class: "fade-floor", "aria-hidden": "true" }),
    h("div", { class: "composer" }, ta,
      h("button", { class: "icon-btn", "aria-label": "Hablar con Ynara", title: "Hablar", onClick: () => app.openVoice() }, icon("mic")),
      sendBtn));
  const chatEl = h("div", { class: "chat col-wide" },
    h("header", { class: "chat-head" },
      title, modeChip,
      h("button", { class: "icon-btn", "aria-label": "Conversaciones", title: "Conversaciones", onClick: historySheet }, icon("nota")),
      h("a", { class: "icon-btn", href: "#/chat/nuevo", "aria-label": "Nueva conversación", title: "Nueva conversación" }, icon("mas"))),
    thread, composerWrap);
  const view = h("div", { class: "chat-wrap" }, chatEl);
  if (window.ResizeObserver) {
    let lastH = 0;
    const ro = new ResizeObserver(([entry]) => {
      if (!composerWrap.isConnected && lastH) { ro.disconnect(); return; }
      const hgt = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? composerWrap.offsetHeight);
      if (!hgt || hgt === lastH) return;
      const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
      lastH = hgt;
      chatEl.style.setProperty("--composer-h", `${hgt}px`);
      if (atBottom && pinned) thread.scrollTop = thread.scrollHeight;
    });
    ro.observe(composerWrap);
  }

  // Texto que vino desde Hoy o la paleta: se envía apenas se monta.
  if (app.pending) { const p = app.pending; app.pending = null; setTimeout(() => submit(p), 60); }
  else if (matchMedia("(min-width: 861px)").matches) setTimeout(() => ta.focus(), 80);
  return view;
}
