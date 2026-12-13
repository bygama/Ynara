"use client";

import { chatTurnTarget } from "@ynara/core/features/chat";
import { useMe } from "@ynara/core/features/profile";
import { AUTO_MODE } from "@ynara/shared-schemas";
import { usePathname, useRouter } from "next/navigation";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { KitIcon } from "@/components/kit/KitIcon";
import { Waves } from "@/components/kit/Textures";
import { useToast } from "@/components/kit/ToastStack";
import { type DiamondState, setDiamondLevel, YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { useAutoModeEnabled, useNewChatMode } from "@/features/chat/autoMode";
import { useBackendSessionStore } from "@/features/chat/backendSessions";
import { spokenReply } from "@/features/chat/spokenReply";
import { useChatStore } from "@/features/chat/store";
import { useChatStream } from "@/features/chat/useChatStream";
import { useVoice, type VoiceState } from "@/features/chat/useVoice";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { speakableText, VoiceError } from "@/lib/voice";
import { useActiveModeStore } from "@/stores/mode";

/** Lo que dice la pantalla en cada estado de la voz (DESIGN.md §12: cinco estados). */
export const VOICE_STATE_TEXT: Record<VoiceState["kind"], string> = {
  idle: "Tocá el diamante para hablar",
  requesting: "Pidiendo el micrófono…",
  denied: "Sin permiso para el micrófono",
  recording: "Te escucho · tocá para terminar",
  transcribing: "Pasando a texto lo que dijiste…",
  waiting: "Pensando",
  speaking: "Hablando · tocá para interrumpir",
  error: "No pude usar la voz",
};

export const VOICE_HINT = {
  start: "Hablá natural. Tocá el diamante para empezar y para terminar.",
  denied: "Podés habilitar el micrófono en el navegador o escribirme en el chat.",
  unsupported: "Este navegador no puede grabar audio. Escribime en el chat.",
} as const;

/** El aviso al cerrar la voz si la charla quedó guardada en otra pantalla. */
export const SAVED_TOAST = "La charla quedó en el chat.";

/**
 * El aviso si se cerró con la respuesta en camino: al salir se corta (el backend
 * la termina y la guarda igual, pero acá queda a medias), y se dice.
 */
export const CUT_TOAST = "La charla quedó en el chat, con la última respuesta a medias.";

/** La última respuesta de la charla terminó (o la IA no estaba): nada quedó cortado. */
function settled(messages: readonly { role: string; status: string }[]): boolean {
  const last = messages.at(-1);
  return last?.role === "assistant" && (last.status === "done" || last.status === "degraded");
}

const NOT_SENT = "No pude mandar lo que dijiste. Probá de nuevo.";

/** El estado del diamante para cada estado de la voz: una sola cosa se mueve por estado. */
function diamondStateOf(kind: VoiceState["kind"]): DiamondState {
  if (kind === "recording") return "listening";
  if (kind === "transcribing" || kind === "waiting") return "thinking";
  if (kind === "speaking") return "speaking";
  return "idle";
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
      latest.current.toast(settled(state.messages[id] ?? []) ? SAVED_TOAST : CUT_TOAST, {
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
      <div className="y-voz-bg y-brand-fill" aria-hidden>
        <span className="y-voz-waves">
          <Waves tone="luz" side="end" />
        </span>
      </div>
      <div className="y-voz-top">
        <button
          type="button"
          className="y-icon-btn"
          aria-label="Cerrar la voz"
          title="Cerrar"
          onClick={onClose}
        >
          <KitIcon name="cerrar" />
        </button>
      </div>
      {sessionId ? (
        <VoiceTurns
          key={sessionId}
          sessionId={sessionId}
          active={active}
          onWrite={goWrite}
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
  onListeningChange: (listening: boolean) => void;
};

/**
 * La toma, el turno y la lectura en una conversación (ADR-029): la misma
 * máquina de la voz del chat (`useVoice`), con lo que se dijo transcripto al
 * terminar y la respuesta de Ynara. El audio y el texto nunca se loguean.
 */
function VoiceTurns({ sessionId, active, onWrite, onListeningChange }: TurnsProps) {
  const reduced = useReducedMotion();
  const narrow = useMediaQuery(BREAKPOINTS.narrowSheet);
  const autoEnabled = useAutoModeEnabled();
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

  const reply = useChatStore((s) => {
    if (!questionId) return null;
    const list = s.messages[sessionId] ?? [];
    const at = list.findIndex((m) => m.id === questionId);
    return at === -1
      ? null
      : (list.slice(at + 1).find((m) => m.role === "assistant")?.text ?? null);
  });

  const voice = useVoice({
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
      return spokenReply(
        useChatStore.getState().messages[sessionId] ?? [],
        userMessageId,
        outcome.finishReason,
      );
    },
  });
  const kind = voice.state.kind;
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

  // El nivel: los anillos al escuchar y los destellos al escuchar y al hablar. No
  // hay un segundo micrófono abierto: es un pulso sintético, y con menos
  // movimiento queda quieto. En reposo no se escribe nada cuadro a cuadro.
  const diamondRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dia = diamondRef.current;
    const stage = stageRef.current;
    const live = kind === "recording" || kind === "speaking";
    if (reduced || !live) {
      setDiamondLevel(dia, null);
      stage?.style.setProperty("--level", "0");
      return undefined;
    }
    let raf = 0;
    const tick = (t: number) => {
      const level =
        kind === "speaking"
          ? 0.35 + 0.3 * Math.abs(Math.sin(t / 130)) * (0.6 + 0.4 * Math.sin(t / 47))
          : 0.15 + 0.1 * Math.abs(Math.sin(t / 420));
      if (kind === "recording") setDiamondLevel(dia, level);
      stage?.style.setProperty("--level", level.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [kind, reduced]);

  // Interrumpir: el diamante se pliega en una línea, una vez.
  const [cut, setCut] = useState(false);
  const press = () => {
    if (kind === "speaking") {
      interruptedRef.current = true;
      if (!reduced) setCut(true);
    }
    voice.press();
  };

  const thinking = kind === "transcribing" || kind === "waiting";
  let hint = "";
  if (!voice.supported) hint = VOICE_HINT.unsupported;
  else if (voice.state.kind === "denied") hint = VOICE_HINT.denied;
  else if (voice.state.kind === "error") hint = voice.state.message;
  else if (heard === null && !thinking && kind !== "speaking") hint = VOICE_HINT.start;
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
  const shownReply = reply ? speakableText(reply) : "";

  return (
    <>
      <div ref={stageRef} className="y-voz-stage">
        <button
          type="button"
          className={cut ? "y-voz-orb is-cut" : "y-voz-orb"}
          onAnimationEnd={() => setCut(false)}
          aria-label={orbLabel}
          aria-disabled={thinking || !voice.supported || undefined}
          // biome-ignore lint/a11y/noAutofocus: la voz es un diálogo y su control principal es el diamante.
          autoFocus
          onClick={press}
        >
          <span className="y-voz-glints" aria-hidden>
            {(["x", "d", "x", "d", "x", "d"] as const).map((k, i) => (
              <i
                // biome-ignore lint/suspicious/noArrayIndexKey: seis destellos fijos.
                key={i}
                className={`y-voz-glint is-${k}`}
                style={{ "--i": i } as CSSProperties}
              />
            ))}
          </span>
          <i className="y-voz-frame" aria-hidden />
          <YnaraDiamond ref={diamondRef} size={narrow ? 136 : 168} state={diamondStateOf(kind)} />
        </button>
        <div className="y-voz-copy">
          <p className="y-voz-state" role="status">
            {VOICE_STATE_TEXT[kind]}
          </p>
          <div className="y-voz-captions">
            {heard ? <p className="y-voz-said">«{heard}»</p> : null}
            {shownReply ? <p className="y-voz-reply">{shownReply}</p> : null}
          </div>
        </div>
      </div>
      <div className="y-voz-bottom">
        <button type="button" className="y-voz-type" onClick={onWrite}>
          <KitIcon name="teclado" size={18} />
          Escribir en el chat
        </button>
        <p className="y-voz-hint">{hint}</p>
      </div>
    </>
  );
}
