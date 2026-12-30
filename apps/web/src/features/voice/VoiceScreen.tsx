"use client";

import "@/features/chat/chat.css";
import { chatTurnTarget } from "@ynara/core/features/chat";
import { useMe } from "@ynara/core/features/profile";
import { AUTO_MODE, CHAT_DAILY_LIMIT_CODE } from "@ynara/shared-schemas";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { KitIcon } from "@/components/kit/KitIcon";
import { Waves } from "@/components/kit/Textures";
import { useToast } from "@/components/kit/ToastStack";
import { Tooltip } from "@/components/kit/Tooltip";
import { type DiamondState, setDiamondLevel, YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { PREMIUM_UPSELL, PremiumLimitLink } from "@/features/billing/PremiumLimitLink";
import { useAutoModeEnabled, useNewChatMode } from "@/features/chat/autoMode";
import { useBackendSessionStore } from "@/features/chat/backendSessions";
import { MessageActions } from "@/features/chat/components/MessageActions";
import { hasLiveTurn } from "@/features/chat/liveTurns";
import { PARTIAL_REPLY, spokenReply, unspokenReason } from "@/features/chat/spokenReply";
import { useChatStore } from "@/features/chat/store";
import { useChatStream } from "@/features/chat/useChatStream";
import { isVoiceSupported, useVoice, type VoiceState } from "@/features/chat/useVoice";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { fallbackPulse, smoothLevel } from "@/lib/audioLevel";
import { cn } from "@/lib/cn";
import { speakableText, VoiceError } from "@/lib/voice";
import { useActiveModeStore } from "@/stores/mode";
import { micHelp } from "./micHelp";

/**
 * Lo que dice la pantalla en cada estado de la voz (DESIGN.md §12: cinco estados).
 * En `error` va el mensaje del error (`voiceOffCopy`); esto es solo el respaldo.
 */
export const VOICE_STATE_TEXT: Record<VoiceState["kind"], string> = {
  idle: "Tocá para hablar",
  requesting: "Pidiendo el micrófono…",
  denied: "Necesito permiso para el micrófono.",
  recording: "Te escucho · tocá para terminar",
  transcribing: "Pasando a texto lo que dijiste…",
  waiting: "Pensando",
  speaking: "Hablando · tocá para interrumpir",
  error: "No pude usar la voz.",
};

/** La voz apagada sin un error de por medio: el navegador o el backend no la dejan. */
export const VOICE_OFF_TEXT = {
  unsupported: "Este navegador no puede grabar audio.",
  unavailable: "La voz no está disponible ahora.",
} as const;

/**
 * La pista de abajo: la primera vez, cómo se usa; apagada, la salida que no es
 * «Escribir en el chat» (ese botón está justo arriba y no se repite), y nunca lo
 * que ya dice el estado.
 */
export const VOICE_HINT = {
  start: "Hablá natural y, cuando termines, tocá de nuevo.",
  retry: "Tocá para probar de nuevo.",
  noMic: "Conectá uno y probá de nuevo.",
  playback: "Quedó escrita en el chat.",
} as const;

/**
 * Errores que no traen salida propia y tienen una mejor que «probá de nuevo»:
 * los de `useVoice` (`NO_MIC`, `PLAYBACK_FAILED`) y el de la lectura del backend
 * (`speech_too_long`), donde probar de nuevo sería grabar otra toma.
 */
const ERROR_EXIT: Readonly<Record<string, string>> = {
  "No encontré un micrófono.": VOICE_HINT.noMic,
  "No pude reproducir la respuesta.": VOICE_HINT.playback,
  "El texto es demasiado largo para leerlo en voz alta.": VOICE_HINT.playback,
  [PARTIAL_REPLY]: VOICE_HINT.playback,
};

/**
 * La cuota del día agotada (429 `voice_quota_exceeded`, se renueva a la
 * medianoche de Buenos Aires): el texto del backend trae además «podés seguir
 * escribiendo», que acá repetiría el botón «Escribir en el chat».
 */
export const VOICE_QUOTA_COPY = {
  state: "Llegaste al límite de voz de hoy.",
  hint: "Mañana vas a poder usarla de nuevo.",
} as const;

/** El mensaje ya dice qué hacer («Probá de nuevo o escribime», «Esperá un momento»). */
const HAS_EXIT = /\b(prob[aá]|escrib|esper[aá]|toc[aá]|pod[eé]s|conect[aá]|arranc[aá])/i;

/** Cómo habilitar el micrófono en este navegador. */
function micHelpHere(): string {
  return micHelp(
    navigator.userAgent,
    navigator.maxTouchPoints,
    window.matchMedia("(display-mode: standalone)").matches,
  );
}

/**
 * La voz apagada dice una sola vez qué pasa (el estado) y una salida concreta:
 * la pista, o solo el botón «Escribir en el chat» si no hay otra (sin grabación,
 * o la voz apagada en el backend) o si el mensaje del error ya trae la suya.
 * `null` si la voz no está apagada.
 */
export function voiceOffCopy(
  state: VoiceState,
  supported: boolean,
  browserSupported: boolean,
): { state: string; hint: string } | null {
  if (!browserSupported) return { state: VOICE_OFF_TEXT.unsupported, hint: "" };
  if (state.kind === "denied") return { state: VOICE_STATE_TEXT.denied, hint: micHelpHere() };
  if (state.kind === "error") {
    if (state.code === "voice_quota_exceeded") return { ...VOICE_QUOTA_COPY };
    const message = state.message.trim() || VOICE_STATE_TEXT.error;
    if (HAS_EXIT.test(message)) return { state: message, hint: "" };
    // Con la transcripción apagada en el backend, probar de nuevo no sirve.
    if (!supported) return { state: message, hint: "" };
    return { state: message, hint: ERROR_EXIT[message] ?? VOICE_HINT.retry };
  }
  if (!supported) return { state: VOICE_OFF_TEXT.unavailable, hint: "" };
  return null;
}

/** El aviso al cerrar la voz si la charla quedó guardada en otra pantalla. */
export const SAVED_TOAST = "La charla quedó en el chat.";

/** El aviso si se cerró con la respuesta en camino: sigue llegando al chat, sin leerse. */
export const ANSWERING_TOAST = "Ynara sigue respondiendo en el chat.";

const NOT_SENT = "No pude mandar lo que dijiste. Probá de nuevo.";

/**
 * Lo que hace la esfera (`data-state` del escenario): en espera, escuchando,
 * pensando, hablando o apagada (sin permiso, con un error o sin grabación en el
 * navegador; ahí el texto dice qué pasa).
 */
export type VoiceStage = "idle" | "listening" | "thinking" | "speaking" | "off";

export function voiceStageOf(kind: VoiceState["kind"], supported: boolean): VoiceStage {
  if (!supported || kind === "denied" || kind === "error") return "off";
  if (kind === "recording") return "listening";
  if (kind === "transcribing" || kind === "waiting") return "thinking";
  if (kind === "speaking") return "speaking";
  return "idle";
}

/**
 * El giro de la marea, en grados por segundo: lento al pensar (ahí manda ella);
 * al hablar acompaña apenas, sin pasar el ritmo de pensar (manda la esfera).
 */
const TIDE_THINKING = 14;
const TIDE_SPEAKING = 6;
const TIDE_SPEAKING_GAIN = 8;

/**
 * El estado del diamante para cada estado de la esfera. Apagada, queda quieto;
 * pensando, también: ahí manda la marea, que gira (una pieza por estado, §6.2).
 */
export function diamondStateOf(stage: VoiceStage): DiamondState {
  return stage === "off" || stage === "thinking" ? "rest" : stage;
}

/** El id de la conversación de `/chat/[id]`, o `null` en otra pantalla. */
function chatIdOf(pathname: string | null): string | null {
  const match = pathname?.match(/^\/chat\/([^/?#]+)$/);
  return match?.[1] ?? null;
}

type Props = {
  /** `false` mientras la pantalla sale: corta la toma y la lectura. */
  active: boolean;
  onClose: () => void;
  /** Ya está montada: el diamante puede medirse para el viaje desde su origen. */
  onReady: () => void;
  /** Avisa si hay una toma en curso (Escape la descarta en vez de cerrar). */
  onListeningChange: (listening: boolean) => void;
};

/**
 * La conversación de la voz. En `/chat/[id]` habla en esa charla; en otra
 * pantalla abre una nueva al entrar y, si al salir quedó vacía, la borra (el
 * historial no junta charlas vacías). Si quedó con algo, avisa que está en el
 * chat, con «Ver».
 */
export function VoiceScreen({ active, onClose, onReady, onListeningChange }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const createSession = useChatStore((s) => s.createSession);
  const newChatMode = useNewChatMode();
  const activeMode = useActiveMode();
  const preferAuto = useActiveModeStore((s) => s.auto);
  const [routeId] = useState(() => {
    const id = chatIdOf(pathname);
    return id && useChatStore.getState().sessions[id] ? id : null;
  });
  const [sessionId, setSessionId] = useState<string | null>(routeId);

  // Lo que la limpieza de abajo necesita, sin volver a correr el efecto.
  const latest = useRef({ router, toast });
  latest.current = { router, toast };
  // Adónde se fue al salir por «Escribir en el chat» (ahí no hace falta el aviso).
  const exitTo = useRef<string | null>(null);
  const start = useRef({ newChatMode, activeMode, preferAuto, createSession });

  // biome-ignore lint/correctness/useExhaustiveDependencies: abre (o no) una charla una sola vez, al entrar; la limpieza es la salida.
  useEffect(() => {
    if (routeId) return undefined;
    const {
      newChatMode: mode,
      activeMode: tint,
      preferAuto: auto,
      createSession: create,
    } = start.current;
    const id =
      mode === AUTO_MODE || auto
        ? create(mode === AUTO_MODE ? tint : mode, { auto: true })
        : create(mode);
    setSessionId(id);
    return () => {
      const state = useChatStore.getState();
      if ((state.messages[id]?.length ?? 0) === 0) {
        state.deleteSession(id);
        return;
      }
      const here = `/chat/${id}`;
      if (window.location.pathname === here || exitTo.current === here) return;
      latest.current.toast(hasLiveTurn(id) ? ANSWERING_TOAST : SAVED_TOAST, {
        action: { label: "Ver", run: () => latest.current.router.push(`/chat/${id}`) },
      });
    };
  }, []);

  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useLayoutEffect(() => {
    if (sessionId) readyRef.current();
  }, [sessionId]);

  const goWrite = () => {
    const id = sessionId;
    const used = id ? (useChatStore.getState().messages[id]?.length ?? 0) > 0 : false;
    const target = id && (used || id === routeId) ? `/chat/${id}` : "/chat";
    exitTo.current = target;
    onClose();
    if (pathname !== target) router.push(target);
  };

  return (
    <>
      <div className="y-voz-bg" aria-hidden />
      <div className="y-voz-top">
        <Tooltip text="Cerrar la voz" side="bottom">
          <button type="button" className="y-icon-btn" aria-label="Cerrar la voz" onClick={onClose}>
            <KitIcon name="cerrar" />
          </button>
        </Tooltip>
      </div>
      {sessionId ? (
        <VoiceTurns
          key={sessionId}
          sessionId={sessionId}
          active={active}
          onWrite={goWrite}
          onNavigate={onClose}
          onListeningChange={onListeningChange}
        />
      ) : null}
    </>
  );
}

type TurnsProps = {
  sessionId: string;
  active: boolean;
  onWrite: () => void;
  /** Un enlace de la pantalla («Ver» en una tarjeta, «Pasar a Premium») cierra la voz. */
  onNavigate: () => void;
  onListeningChange: (listening: boolean) => void;
};

/**
 * La toma, el turno y la lectura en una conversación (ADR-029): la misma
 * máquina de la voz del chat (`useVoice`), con lo que se dijo transcripto al
 * terminar y la respuesta de Ynara. La esfera se mueve con el volumen real de
 * lo que se escucha y de lo que suena. El audio, el texto y los niveles nunca
 * se loguean ni salen del navegador.
 */
function VoiceTurns({ sessionId, active, onWrite, onNavigate, onListeningChange }: TurnsProps) {
  const reduced = useReducedMotion();
  const autoEnabled = useAutoModeEnabled();
  // El navegador puede grabar (aparte de que el backend tenga la transcripción prendida).
  const [browserSupported] = useState(isVoiceSupported);
  const appendUserMessage = useChatStore((s) => s.appendUserMessage);
  const setMessageStatus = useChatStore((s) => s.setMessageStatus);
  const getBackendSessionId = useBackendSessionStore((s) => s.getBackendSessionId);
  const stream = useChatStream(sessionId);
  // La pantalla sigue abierta: una transcripción que llega en la salida se descarta.
  const activeRef = useRef(active);
  activeRef.current = active;
  const { data: me } = useMe();
  const handsFree = me?.preferences.hands_free === true;
  // Lo que dijiste (al terminar de transcribir) y la pregunta cuya respuesta se muestra.
  const [heard, setHeard] = useState<string | null>(null);
  const [questionId, setQuestionId] = useState<string | null>(null);

  const answer = useChatStore((s) => {
    if (!questionId) return undefined;
    const list = s.messages[sessionId] ?? [];
    const at = list.findIndex((m) => m.id === questionId);
    return at === -1 ? undefined : list.slice(at + 1).find((m) => m.role === "assistant");
  });

  const voice = useVoice({
    // La esfera dibuja el volumen real de la toma y de la respuesta.
    meter: true,
    onTranscript: async (text) => {
      // Se cerró mientras se transcribía: no se manda nada (ni queda en el chat).
      if (!activeRef.current) return null;
      const state = useChatStore.getState();
      const session = state.sessions[sessionId];
      // Otra respuesta en curso en esta charla (escrita): la toma no se pierde en silencio.
      const busy = (state.messages[sessionId] ?? []).some((m) => m.status === "streaming");
      if (!session || busy) throw new VoiceError("voice_not_sent", NOT_SENT);
      setHeard(text);
      const userMessageId = appendUserMessage(sessionId, text);
      setQuestionId(userMessageId);
      const target = chatTurnTarget(session, getBackendSessionId(sessionId), { autoEnabled });
      const outcome = await stream.send({ text, ...target }, userMessageId);
      if (!outcome.started) {
        setMessageStatus(sessionId, userMessageId, "error");
        throw new VoiceError("voice_not_sent", NOT_SENT);
      }
      // Se cerró con la respuesta en camino: queda en el chat, no se lee.
      if (!activeRef.current) return null;
      const list = useChatStore.getState().messages[sessionId] ?? [];
      // Acá no se ve el hilo: si no hay nada que leer, se dice por qué.
      const why = unspokenReason(list, userMessageId, outcome.finishReason);
      if (why) throw new VoiceError(why.code, why.message);
      return spokenReply(list, userMessageId, outcome.finishReason);
    },
  });
  const kind = voice.state.kind;
  const stage = voiceStageOf(kind, voice.supported);
  const listening = kind === "recording" || kind === "requesting";

  useEffect(() => {
    onListeningChange(listening);
  }, [listening, onListeningChange]);

  // Al entrar, escucha: tocar el diamante de la muesca ya fue el gesto de hablar.
  const startedRef = useRef(false);
  const pressRef = useRef(voice.press);
  pressRef.current = voice.press;
  useEffect(() => {
    if (startedRef.current || !voice.supported) return;
    startedRef.current = true;
    pressRef.current();
  }, [voice.supported]);

  // Al salir: sin micrófono abierto ni voz sonando.
  const stopRef = useRef(voice);
  stopRef.current = voice;
  useEffect(() => {
    if (active) return;
    stopRef.current.cancel();
    stopRef.current.dismiss();
  }, [active]);

  // Manos libres (Vos → Voz): al terminar de hablar, vuelve a escuchar. Si la
  // persona la cortó, no: interrumpir es callarla, no pedir otra toma.
  const prevKind = useRef(kind);
  const interruptedRef = useRef(false);
  useEffect(() => {
    const prev = prevKind.current;
    prevKind.current = kind;
    if (prev !== "speaking" || kind !== "idle") return undefined;
    const interrupted = interruptedRef.current;
    interruptedRef.current = false;
    if (!active || !handsFree || interrupted) return undefined;
    const timer = setTimeout(() => pressRef.current(), 350);
    return () => clearTimeout(timer);
  }, [kind, active, handsFree]);

  // Lo que mueve a la esfera, escrito cuadro a cuadro en el escenario, sin pasar
  // por React:
  //  - `--level` (0..1): el volumen real de la voz de la persona al escuchar y
  //    del audio de la respuesta al hablar (`voice.level`, que mide el micrófono
  //    de la toma, no abre otro). Si no hay con qué medir, un pulso de respaldo.
  //  - `--turn` (grados): el giro de la marea, lento al pensar y con la voz al
  //    hablar. Se acumula: al cambiar de estado se queda donde estaba, no salta.
  // El diamante no recibe el nivel: en la voz manda una pieza por estado (el aura
  // al escuchar, la esfera al hablar; DESIGN.md §6.2). Queda en su estado con el
  // nivel fijo en 0: sin anillos que crecen ni núcleo que late.
  // Con menos movimiento el nivel queda en 0 y nada gira; en reposo no se
  // escribe nada.
  const diamondRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef(voice.level);
  levelRef.current = voice.level;
  const turnRef = useRef(0);
  useEffect(() => {
    const dia = diamondRef.current;
    const el = stageRef.current;
    const source = stage === "listening" ? "recording" : stage === "speaking" ? "speaking" : null;
    setDiamondLevel(dia, source ? 0 : null);
    if (reduced || !source) {
      el?.removeAttribute("data-live");
      el?.style.setProperty("--level", "0");
    } else {
      el?.setAttribute("data-live", "");
    }
    if (reduced || (!source && stage !== "thinking")) return undefined;
    let raf = 0;
    let last = 0;
    let shown = 0;
    const tick = (t: number) => {
      // Una pestaña que volvió de estar oculta no pega un salto.
      const dt = last ? Math.min(t - last, 100) : 16;
      last = t;
      if (source) {
        const measured = levelRef.current();
        shown = smoothLevel(shown, measured ?? fallbackPulse(source, t), dt);
        el?.style.setProperty("--level", shown.toFixed(3));
      }
      if (source !== "recording") {
        const speed = source ? TIDE_SPEAKING + shown * TIDE_SPEAKING_GAIN : TIDE_THINKING;
        turnRef.current = (turnRef.current + (speed * dt) / 1000) % 360;
        el?.style.setProperty("--turn", turnRef.current.toFixed(2));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stage, reduced]);

  // Interrumpir: el diamante se pliega en una línea, una vez.
  const [cut, setCut] = useState(false);
  const press = () => {
    if (kind === "speaking") {
      interruptedRef.current = true;
      if (!reduced) setCut(true);
    }
    voice.press();
  };

  const thinking = stage === "thinking";
  const off = voiceOffCopy(voice.state, voice.supported, browserSupported);
  // Apagada, la pista es la salida. Si no, va en reposo y solo la primera vez:
  // escuchando o hablando, el estado de arriba ya dice qué hacer (texto de
  // ayuda permanente, no).
  const hint = off ? off.hint : kind === "idle" && heard === null ? VOICE_HINT.start : "";
  const orbLabel =
    kind === "recording"
      ? "Terminar y mandar"
      : kind === "requesting"
        ? "Cancelar"
        : kind === "speaking"
          ? "Interrumpir"
          : thinking
            ? "Pensando"
            : "Hablar";
  const shownReply = answer ? speakableText(answer.text) : "";
  // Lo que hizo, con «Ver» y «Deshacer», cuando la respuesta cerró.
  const actions = answer?.status === "done" ? (answer.actions ?? []) : [];

  return (
    <>
      <div ref={stageRef} className="y-voz-stage" data-state={stage}>
        <button
          type="button"
          className={cn("y-voz-orb y-press", cut && "is-cut")}
          onAnimationEnd={() => setCut(false)}
          aria-label={orbLabel}
          aria-disabled={thinking || !voice.supported || undefined}
          // biome-ignore lint/a11y/noAutofocus: la voz es un diálogo y su control principal es la esfera.
          autoFocus
          onClick={press}
        >
          {/* El aura y la esfera: el relleno de marca, con la marea del territorio adentro. */}
          <span className="y-voz-body" aria-hidden>
            <i className="y-voz-ring" />
            <span className="y-voz-sphere y-brand-fill">
              <Waves tone="luz" className="y-voz-tide" />
            </span>
          </span>
          <YnaraDiamond ref={diamondRef} state={diamondStateOf(stage)} />
        </button>
        <div className="y-voz-copy">
          <p className="y-voz-state" role="status">
            {off ? off.state : VOICE_STATE_TEXT[kind]}
          </p>
          <div className="y-voz-captions">
            {heard ? <p className="y-voz-said">«{heard}»</p> : null}
            {shownReply ? (
              <p className={cn("y-voz-reply", actions.length > 0 && "is-short")}>{shownReply}</p>
            ) : null}
            {actions.length > 0 ? (
              <MessageActions actions={actions} latest onNavigate={onNavigate} />
            ) : null}
          </div>
        </div>
      </div>
      <div className="y-voz-bottom">
        <div className="y-voz-acts">
          {kind === "denied" ? (
            <Button className="y-voz-type" onClick={voice.press}>
              Reintentar
            </Button>
          ) : null}
          <Button icon="teclado" className="y-voz-type" onClick={onWrite}>
            Escribir en el chat
          </Button>
        </div>
        <p className="y-voz-hint">{hint}</p>
        {PREMIUM_UPSELL &&
        voice.state.kind === "error" &&
        (voice.state.code === "voice_quota_exceeded" ||
          voice.state.code === CHAT_DAILY_LIMIT_CODE) ? (
          <PremiumLimitLink className="y-link-btn y-voz-premium" onNavigate={onNavigate} />
        ) : null}
      </div>
    </>
  );
}
