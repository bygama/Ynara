// Voz de Ynara. Usa la Web Speech API del navegador: reconocimiento
// (SpeechRecognition) y síntesis (speechSynthesis). Diseño híbrido: pantalla de
// voz con subtítulos en vivo, y cada turno queda guardado en el chat.
// Si no hay micrófono o el navegador no reconoce voz, quedan dos caminos:
// escribir, o la demo guiada (un guion que se reproduce solo; también está en la
// paleta de comandos).

import { state, reducedMotion } from "./state.js";
import { sendTurn, renderCard } from "./convo.js";
import { respond } from "./brain.js";
import { GUIDED, MODE } from "./data.js";
import { app } from "./app.js";
import { h, icon, diamond, openDialog, plain, toast, waves } from "./ui.js";
import { appear } from "./micro.js";
import { setOrb, setView } from "./field.js";

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;

export const voiceSupport = () => ({ stt: !!SR, tts: !!synth });

export function spanishVoices() {
  if (!synth) return [];
  const rank = (v) => (/es-AR/i.test(v.lang) ? 0 : /es-(419|US|MX|UY|CL|CO)/i.test(v.lang) ? 1 : 2);
  return synth.getVoices().filter((v) => /^es/i.test(v.lang)).sort((a, b) => rank(a) - rank(b));
}
// Chrome carga las voces de forma asíncrona: al llegar, se refresca Tú.
synth?.addEventListener?.("voiceschanged", () => { if (location.hash.startsWith("#/tu")) app.rerender(); });
synth?.getVoices();

/** Dice un texto. `onWord(i)` avisa el avance para resaltar los subtítulos. */
export function speak(text, { onWord, onEnd } = {}) {
  // Los dos puntos de un título («Reunión con el cliente: propuesta») se leen como una pausa; las horas (15:00), no.
  const clean = plain(text).replace(/[«»]/g, "").replace(/:(?!\d)/g, ",").replace(/\n+/g, ". ").replace(/\s+/g, " ").trim();
  const words = clean.split(" ");
  if (!synth || !synth.getVoices().length) {
    // Sin síntesis o sin voces instaladas: se simula el avance para que los
    // subtítulos igual acompañen, al ritmo de una lectura en voz alta.
    let i = 0, over = false;
    const id = setInterval(() => { onWord?.(i++); if (i >= words.length) { clearInterval(id); over = true; onEnd?.(); } }, 250 / state.settings.rate);
    return () => { clearInterval(id); if (!over) { over = true; onEnd?.(); } };
  }
  synth.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  const voices = spanishVoices();
  const chosen = voices.find((v) => v.name === state.settings.voice) || voices[0];
  if (chosen) { u.voice = chosen; u.lang = chosen.lang; } else u.lang = "es-AR";
  u.rate = state.settings.rate;
  let done = false, boundary = false, idx = 0;
  const finish = () => { if (done) return; done = true; clearInterval(timer); onWord?.(words.length); onEnd?.(); };
  u.onboundary = (e) => {
    if (e.name && e.name !== "word") return;
    boundary = true;
    idx = clean.slice(0, e.charIndex).split(" ").length - 1;
    onWord?.(idx);
  };
  u.onend = finish;
  u.onerror = finish;
  // Algunas voces no emiten "boundary": avance estimado como respaldo.
  const timer = setInterval(() => { if (!boundary && idx < words.length) onWord?.(idx++); }, 230 / state.settings.rate);
  synth.speak(u);
  return () => { synth.cancel(); finish(); };
}

export function stopSpeaking() { synth?.cancel(); }

/** Nivel del micrófono (0–1) para que el diamante reaccione a la voz. */
async function micLevel(onLevel) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const an = ac.createAnalyser();
    an.fftSize = 256;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    let raf = 0, smooth = 0;
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) ** 2;
      const rms = Math.sqrt(sum / buf.length) / 128;
      smooth += (Math.min(1, rms * 5) - smooth) * 0.35;
      onLevel(smooth);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ac.close(); };
  } catch { return null; }
}

const LABEL = { idle: "Tocá el diamante para hablar", listening: "Te escucho", thinking: "Pensando", speaking: "Hablando · tocá para interrumpir", guided: "Demo guiada · un ensayo", noMic: "Sin micrófono · escribime" };

/** El diamante desde el que se abre la voz: el que se tocó, o el de la barra o el campo que se ve. */
function originOf(trigger) {
  const shown = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const box = el.closest("button, a") || el;
    const cs = getComputedStyle(box);
    return cs.visibility !== "hidden" && +cs.opacity > 0.05;
  };
  const t = trigger instanceof Element && trigger.matches("button, a[href]") ? trigger : null;
  const cands = [t?.querySelector(".ydia-core, .dia"), t?.matches?.('[aria-label="Hablar con Ynara"]') ? t : null,
    // Escritorio (marco): el diamante de la muesca. Móvil: el de la barra. El .talk del campo queda de respaldo.
    document.querySelector(".notch .ydia-core"), document.querySelector(".ask-btn .ydia-core"), document.querySelector(".talk .dia")];
  return cands.find(shown) || null;
}

let opening = false;

export function openVoice({ guided = false } = {}) {
  if (opening || document.querySelector("dialog.voice")) return;
  opening = true;
  setTimeout(() => { opening = false; }, 400);
  // La charla se crea con el primer turno (sendTurn), no al abrir: nada de charlas vacías.
  const trigger = document.activeElement;

  let st = "idle", rec = null, stopMic = null, stopSpeak = null, closed = false, guidedRun = false, level = 0, fake = 0;
  const support = voiceSupport();

  // El diamante es el control principal: tocarlo habla, escucha o interrumpe.
  // Sigue el estado global de Ynara (setOrb) y late con el nivel de la voz.
  const dia = diamond({ follow: true });
  dia.style.removeProperty("--size");          // el tamaño lo pone el CSS (168 px, 136 en angosto)
  // Como el póster tipográfico de la guía: el diamante blanco dentro de un cuadrado
  // redondeado con contorno blanco, y alrededor destellos del territorio (cruces y
  // diamantes chicos) que se encienden con la voz (--level, lo pone setOrb).
  const glints = h("span", { class: "voice-glints", "aria-hidden": "true" },
    ["x", "d", "x", "d", "x", "d"].map((k, i) => h("i", { class: `vg vg-${k}`, style: { "--i": i } })));
  const orbEl = h("button", { class: "voice-orb", "aria-label": "Hablar" }, glints, h("i", { class: "voice-frame", "aria-hidden": "true" }), dia);
  // Superficie de marca: el tinte del modo en gradiente y las ondas del territorio en
  // blanco, que respiran con el nivel de la voz. Es una capa aparte para fundirla sola.
  const bg = h("div", { class: "voice-bg", "aria-hidden": "true" }, waves({ tone: "luz" }));
  const stateEl = h("div", { class: "voice-state", role: "status" });
  const capUser = h("p", { class: "cap-user" });
  const capAi = h("p", { class: "cap-ai" });
  const cards = h("div", { class: "voice-cards" });
  const hint = h("p", { class: "voice-hint", role: "status" });
  let noMic = false;
  const typeInput = h("input", { class: "input", type: "text", placeholder: "Escribí lo que querés decir…", "aria-label": "Escribir en lugar de hablar", autocomplete: "off", enterkeyhint: "send" });
  const typeForm = h("form", { class: "voice-type", hidden: true, onSubmit: (e) => { e.preventDefault(); const v = typeInput.value.trim(); if (!v) return; typeInput.value = ""; turn(v); } },
    typeInput, h("button", { class: "btn btn-primary" }, "Enviar"));
  const keysBtn = h("button", { class: "vbtn", "aria-label": "Escribir en lugar de hablar", title: "Escribir", "aria-expanded": "false", onClick: () => { stopListening(); toggleTyping(typeForm.hidden); } }, icon("teclado"));

  function toggleTyping(open) {
    typeForm.hidden = !open;
    keysBtn.setAttribute("aria-expanded", String(open));
    if (open) typeInput.focus();
  }

  /** Texto de ayuda, con la demo guiada a mano solo cuando no hay voz o permiso. */
  function say(text, { offerGuided = false } = {}) {
    hint.replaceChildren(text || "");
    // Sin voz, la demo guiada es la acción principal: un botón, no un enlace suelto.
    if (offerGuided) hint.append(h("span", { class: "vh-act" }, h("button", { class: "btn btn-ghost btn-sm", type: "button", onClick: runGuided }, icon("play", 16), "Ver la demo guiada")));
  }

  function setState(next) {
    st = next;
    setOrb({ state: next });
    stateEl.textContent = guidedRun && next !== "speaking" && next !== "thinking" ? LABEL.guided : next === "idle" && noMic ? LABEL.noMic : LABEL[next];
    orbEl.setAttribute("aria-label", next === "listening" ? "Dejar de escuchar" : next === "speaking" ? "Interrumpir" : "Hablar");
  }

  // El diamante late con el micrófono; al hablar Ynara, con un pulso sintético.
  let raf = 0, lastLv = -1;
  const frame = (t) => {
    if (st === "speaking") fake = 0.35 + 0.3 * Math.abs(Math.sin(t / 130)) * (0.6 + 0.4 * Math.sin(t / 47));
    else if (st === "listening" && !stopMic) fake = 0.15 + 0.1 * Math.abs(Math.sin(t / 420));
    else fake = 0;
    const lv = reducedMotion() ? 0 : st === "listening" && stopMic ? level : fake;
    // En reposo el nivel queda en 0: no se reescribe cuadro a cuadro.
    if (lv || lastLv) { setOrb({ level: lv }); bg.style.setProperty("--level", lv.toFixed(3)); }
    lastLv = lv;
    raf = requestAnimationFrame(frame);
  };

  function listen() {
    if (closed || guidedRun) return;
    stopSpeak?.(); stopSpeak = null;
    if (!SR) { showTyping("Este navegador no reconoce voz. Escribime lo que quieras decir."); return; }
    try { rec?.abort(); } catch { /* ya estaba detenido */ }
    rec = new SR();
    rec.lang = "es-AR";
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onstart = () => { setState("listening"); capUser.textContent = ""; capUser.classList.add("interim"); };
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      capUser.textContent = finalText || interim;
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") showTyping("No tengo permiso para usar el micrófono. Podés habilitarlo en el navegador o escribirme.");
      else if (e.error === "network") showTyping("El reconocimiento de voz necesita conexión. Mientras, escribime.");
    };
    rec.onend = () => {
      if (closed) return;
      const said = finalText.trim();
      if (said) turn(said);
      else if (st === "listening") setState("idle");
    };
    try { rec.start(); } catch { setState("idle"); }
    if (!stopMic) micLevel((v) => { level = v; }).then((stop) => { if (closed) stop?.(); else stopMic = stop; });
  }

  function stopListening() { try { rec?.stop(); } catch { /* nada que detener */ } }

  function showTyping(message) {
    noMic = true;
    setState("idle");
    say(message, { offerGuided: true });
    toggleTyping(true);
  }

  /** Un turno completo: lo que dijo el usuario → respuesta hablada con subtítulos que aparecen por palabra. */
  function turn(text, { rehearse = false } = {}) {
    return new Promise((resolve) => {
      capUser.classList.remove("interim");
      capUser.textContent = rehearse ? `Ejemplo: «${text}»` : `«${text}»`;
      capAi.replaceChildren();
      capAi.classList.remove("all");
      cards.replaceChildren();
      setState("thinking");
      setTimeout(() => {
        if (closed) return resolve();
        // La demo guiada ensaya: respuesta sin escribir nada (ni chat, ni agenda, ni
        // memoria, ni el modo global). El tinte cambia solo en esta pantalla.
        let ai;
        if (rehearse) {
          ai = respond(text, { dry: true });
          dlg.style.setProperty("--tint", `var(--tint-${ai.mode})`);
        } else {
          ai = sendTurn(text, "voz").ai;
          delete ai.fresh;
        }
        const words = plain(ai.text).replace(/\n+/g, " ").split(/\s+/).filter(Boolean);
        const spans = words.map((w) => h("span", { class: "vw" }, w));
        capAi.replaceChildren(...spans.flatMap((s, k) => (k ? [" ", s] : [s])));
        // Con «menos movimiento», la frase aparece entera.
        if (reducedMotion()) capAi.classList.add("all");
        for (const c of ai.cards || []) cards.append(appear(renderCard(c, { compact: true, demo: rehearse }), 0, { fade: true }));
        say(ai.switched ? `Pasé a modo ${MODE[ai.mode].label}.` : "");
        setState("speaking");
        let shown = -1;
        stopSpeak = speak(ai.text, {
          onWord: (i) => { for (let k = shown + 1; k <= Math.min(i, spans.length - 1); k++) spans[k].classList.add("said"); shown = Math.max(shown, i); },
          onEnd: () => {
            stopSpeak = null;
            capAi.classList.add("all");
            if (closed) return resolve();
            setState("idle");
            resolve();
            if (!guidedRun && state.settings.handsFree && SR && typeForm.hidden) setTimeout(listen, 350);
          },
        });
      }, 620);
    });
  }

  async function runGuided() {
    if (guidedRun || closed) return;
    guidedRun = true;
    stopListening();
    toggleTyping(false);
    say("Demo guiada: un guion de ejemplo. No se guarda nada. Tocá el diamante para cortarla.");
    for (const line of GUIDED) {
      if (closed || !guidedRun) break;
      setState("listening");
      capAi.replaceChildren(); cards.replaceChildren();
      capUser.classList.add("interim");
      capUser.textContent = "Ejemplo: ";
      for (const ch of line) { if (closed || !guidedRun) break; capUser.textContent += ch; await sleep(28); }
      await sleep(450);
      if (closed || !guidedRun) break;
      await turn(line, { rehearse: true });
      await sleep(900);
    }
    guidedRun = false;
    dlg.style.removeProperty("--tint");
    if (!closed) { setState("idle"); say("Fin de la demo guiada. Fue un ensayo: no guardé nada."); }
  }

  function interrupt() {
    if (guidedRun) { guidedRun = false; stopSpeak?.(); stopSpeak = null; dlg.style.removeProperty("--tint"); setState("idle"); say("Demo guiada detenida. No guardé nada."); return; }
    if (st === "speaking") {
      // La interrupción pliega el diamante en una línea, una vez.
      orbEl.classList.remove("cut"); void orbEl.offsetWidth; orbEl.classList.add("cut");
      stopSpeak?.(); stopSpeak = null; listen();
    }
    else if (st === "listening") stopListening();
    else if (st === "idle") listen();
  }
  orbEl.addEventListener("click", interrupt);
  orbEl.addEventListener("animationend", (e) => { if (e.animationName === "voice-cut") orbEl.classList.remove("cut"); });

  // Continuidad: el diamante que se tocó crece hasta el centro de la pantalla, y al
  // cerrar vuelve a su lugar. Las distancias van en variables; el movimiento, en CSS.
  const from = originOf(trigger);
  const dlg = openDialog("voice", (close) =>
    h("div", { class: "voice-in brand-surface" }, bg,
      h("div", { class: "voice-top" },
        h("button", { class: "icon-btn", "aria-label": "Cerrar la voz", title: "Cerrar", onClick: close }, icon("cerrar"))),
      h("div", { class: "voice-stage" }, orbEl, h("div", { class: "voice-copy" }, stateEl, h("div", { class: "captions", "aria-live": "polite" }, capUser, capAi), cards)),
      h("div", { class: "voice-bottom" },
        typeForm,
        h("div", { class: "voice-ctrls" }, keysBtn),
        hint)), { exit: true, behind: false });

  const measure = () => {
    if (!from?.isConnected) return false;
    const core = dia.querySelector(".ydia-core");
    const a = from.getBoundingClientRect(), b = core.getBoundingClientRect();
    if (!a.width || !b.width) return false;
    dlg.style.setProperty("--ox", `${(a.left + a.width / 2 - (b.left + b.width / 2)).toFixed(1)}px`);
    dlg.style.setProperty("--oy", `${(a.top + a.height / 2 - (b.top + b.height / 2)).toFixed(1)}px`);
    dlg.style.setProperty("--os", Math.min(1, a.width / b.width).toFixed(3));
    return true;
  };
  if (!reducedMotion()) {
    dlg.classList.add(measure() ? "grow" : "fade");
    dia.addEventListener("animationend", function off(e) {
      if (e.target !== dia) return;
      dlg.classList.remove("grow", "fade"); dia.removeEventListener("animationend", off);
    });
    (from?.closest(".ydia") || from)?.classList.add("voice-src");
  }
  // Al irse, el diamante vuelve a su origen (medido de nuevo: la pantalla pudo cambiar).
  // Si se cierra a mitad del viaje de entrada, el mismo viaje se invierte desde donde
  // está (no salta al centro para volver).
  new MutationObserver((_, obs) => {
    if (!dlg.classList.contains("leaving")) return;
    obs.disconnect();
    const g = dlg.classList.contains("grow") && dia.getAnimations().find((a) => a.animationName === "voice-grow" && a.playState === "running");
    if (g) { g.reverse(); return; }
    dlg.classList.remove("grow", "fade"); dlg.classList.toggle("home", measure());
  })
    .observe(dlg, { attributes: true, attributeFilter: ["class"] });

  document.documentElement.classList.add("voice-open");
  setView("voice");
  raf = requestAnimationFrame(frame);

  dlg.addEventListener("close", () => {
    closed = true; guidedRun = false;
    document.documentElement.classList.remove("voice-open");
    (from?.closest(".ydia") || from)?.classList.remove("voice-src");
    setOrb({ state: "idle", level: 0 });
    cancelAnimationFrame(raf);
    try { rec?.abort(); } catch { /* ya estaba detenido */ }
    stopSpeak?.(); stopSpeaking(); stopMic?.();
    app.rerender();
  });
  dlg.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !e.target.closest("input, button, a")) { e.preventDefault(); interrupt(); }
  });

  setState("idle");
  orbEl.focus({ preventScroll: true });
  if (!support.tts) toast("Este navegador no tiene voz: vas a ver los subtítulos.");
  if (guided) runGuided();
  else if (SR) { say("Hablá natural. Tocá el diamante o la barra espaciadora para hablar o interrumpir."); listen(); }
  else showTyping("Este navegador no reconoce voz. Escribime lo que quieras decir.");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
