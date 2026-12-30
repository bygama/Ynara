"use client";

import {
  type ChatTurnInstruction,
  chatTurnTarget,
  displayMode,
  replacesOnResend,
} from "@ynara/core/features/chat";
import {
  AUTO_MODE,
  CONTINUE_AFTER_MAX_LENGTH,
  chatResendRejected,
  type Mode,
} from "@ynara/shared-schemas";
import { useEffect, useRef, useState } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { LivingField } from "@/components/ui/LivingField";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { siteConfig } from "@/config/site";
import { useMe } from "@/features/profile/api";
import { useActiveMode } from "@/hooks/useActiveMode";
import { FEATURES } from "@/lib/features";
import { VoiceError } from "@/lib/voice";
import { useUserStore } from "@/stores/user";
import { useAutoModeEnabled, useNewChatMode } from "../autoMode";
import { useBackendSessionStore } from "../backendSessions";
import { firstBackendIdOf } from "../liveTurns";
import { useMessageJump } from "../messageJump";
import { plainText } from "../plainText";
import { withQuote } from "../quote";
import type { RepeatVariant } from "../repeatVariants";
import { conversationTitle } from "../sessionTitle";
import { spokenReply } from "../spokenReply";
import { type ChatUiMessage, useChatStore } from "../store";
import { resendPlan } from "../turnsToDrop";
import { useChatShortcuts } from "../useChatShortcuts";
import { useChatStream } from "../useChatStream";
import { takeFirstMessage, useStartChat } from "../useStartChat";
import { isVoiceTakeBusy, useVoice } from "../useVoice";
import { ChatHead } from "../v2/ChatHead";
import { ChatLayout } from "../v2/ChatLayout";
import { ChatSlots } from "../v2/ChatSlots";
import { ChatStart } from "../v2/ChatStart";
import { Composer, type ComposerFill } from "../v2/Composer";
import { ModeControl } from "../v2/ModeControl";
import type { ChatSuggestion } from "../v2/suggestions";
import { ChatComposer } from "./ChatComposer";
import { ChatHeader } from "./ChatHeader";
import { ChatModeButton } from "./ChatModeButton";
import { type EditRequest, MessageList } from "./MessageList";
import { QuoteAction } from "./QuoteAction";
import { ShortcutsSheet } from "./ShortcutsSheet";

const VOICE_NOT_SENT = "No pude mandar lo que dijiste. Probá de nuevo.";

/**
 * Lo que se manda al apretar «Seguir» en una respuesta cortada por largo. Se
 * ve como una pregunta más: es lo que la persona pidió.
 */
export const CONTINUE_TEXT = "Seguí desde donde quedaste.";

/**
 * Lo que dice la pregunta de «Seguir» después de detener una respuesta. Desde
 * dónde seguir (`continueAfterStopAnchor`) viaja aparte, en la instrucción
 * `"continue"`: no son palabras de la persona.
 */
export const CONTINUE_AFTER_STOP_LABEL = "Seguí";

/** Cuántas palabras del final de una respuesta detenida marcan desde dónde seguir. */
const STOP_ANCHOR_WORDS = 6;

/**
 * Hasta dónde leyó la persona una respuesta que detuvo: sus últimas palabras,
 * el `continue_after` de «Seguir». El backend termina y guarda la respuesta
 * entera aunque se detenga (`_chat_stream.py`, decisión 3): «desde donde
 * quedaste» seguiría desde un final que la persona no leyó.
 */
export function continueAfterStopAnchor(partial: string): string {
  // Las palabras como se leen: sin la sintaxis del markdown (un enlace queda
  // en su texto, una viñeta o un título no cuentan como palabra) ni comillas
  // que se anidarían con las de la cita.
  const plain = partial
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~«»"]/g, "")
    .replace(/[#>|]/g, " ");
  const words = plain
    .trim()
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(-STOP_ANCHOR_WORDS);
  // Sin el signo final: «… café.».» se lee mal.
  const anchor = words.join(" ").replace(/[.,;:…]+$/, "");
  // Dentro del tope, quedándose con el final y de a caracteres enteros: un
  // emoji son dos unidades UTF-16 y cortarlo al medio deja un carácter roto.
  // Contar unidades cumple los dos topes (Zod cuenta unidades; Pydantic,
  // caracteres).
  let kept = "";
  for (const char of Array.from(anchor).reverse()) {
    if (kept.length + char.length > CONTINUE_AFTER_MAX_LENGTH) break;
    kept = char + kept;
  }
  return kept.trim();
}

/** El campo de escritura, al que llevan «/», «Citar» y cancelar una edición. */
const COMPOSER_FIELD = 'textarea[aria-label="Escribí tu mensaje"]';

/** Cuánto dura el aviso de copiar en la línea de abajo del campo. */
const NOTICE_MS = 2000;

/** Lo que dice el aviso al copiar la última respuesta con el teclado. */
export const COPY_NOTICE = {
  copied: "Respuesta copiada.",
  failed: "No se pudo copiar la respuesta.",
  empty: "Todavía no hay una respuesta para copiar.",
} as const;

/**
 * Pantalla de conversación (W3, streaming). Orquesta el flujo optimistic:
 * el mensaje del usuario aparece al instante, `useChatStream` abre el SSE
 * `POST /v1/chat/stream` y el assistant crece token a token (el placeholder
 * en "streaming" se cierra como "done" al recibir el evento `done`).
 *
 * Reemplaza la `useMutation`/`sendChatMessage` del path no-streaming (W2);
 * el guard de "un solo mensaje en vuelo" lo provee ahora el hook.
 */
export function ChatScreen({ sessionId }: { sessionId: string }) {
  const session = useChatStore((s) => s.sessions[sessionId]);
  const messages = useChatStore((s) => s.messages[sessionId]);
  const appendUserMessage = useChatStore((s) => s.appendUserMessage);
  const setMessageStatus = useChatStore((s) => s.setMessageStatus);
  const rewindToUserMessage = useChatStore((s) => s.rewindToUserMessage);
  const setSessionMode = useChatStore((s) => s.setSessionMode);
  const undoRewind = useChatStore((s) => s.undoRewind);
  // «Automático» (ADR-035): con el flag prendido, el modo se cambia en la misma
  // conversación (cabecera y modo de cada respuesta abren la misma hoja).
  const autoEnabled = useAutoModeEnabled();
  const [modesOpen, setModesOpen] = useState(false);
  // El pasaje citado con «Citar», que sale con el próximo mensaje.
  const [quote, setQuote] = useState<string | null>(null);
  // La hoja de atajos, el aviso de copiar y el pedido de editar con ↑.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editRequest, setEditRequest] = useState<EditRequest | null>(null);
  // Diseño nuevo: lo que se deja en el campo sin mandar, la respuesta que se está
  // escuchando («Escuchar») y el mensaje al que lleva un resultado de la búsqueda.
  const [fill, setFill] = useState<ComposerFill | null>(null);
  const [listeningId, setListeningId] = useState<string | null>(null);
  const jump = useMessageJump(sessionId);
  // La última respuesta sigue entrando (stream abierto o palabras que todavía
  // aparecen): el orbe de la cabecera no late hasta que termina.
  const [turnRunning, setTurnRunning] = useState(false);
  const startChat = useStartChat();
  const newChatMode = useNewChatMode();
  const activeMode = useActiveMode();

  // Un turno a la vez por conversación: el composer queda `busy` mientras
  // `isStreaming`, y un segundo `send()` no arranca. El turno vive aparte de la
  // pantalla: si la persona se va y vuelve, sigue acá.
  const stream = useChatStream(sessionId);

  // `sessionId` es el id LOCAL (crypto.randomUUID del store de core), que el
  // backend no conoce: solo crea sesión cuando el request manda `session_id:
  // null`, y devuelve 404 para un id que no insertó él. Por eso al backend le
  // mandamos el id REAL que confirmó en el `done` del primer turno —o `null` si
  // todavía no lo confirmó (sesión nueva). El hook adopta el id real y a partir
  // del 2do turno lo reusa, encadenando la conversación server-side.
  const getBackendSessionId = useBackendSessionStore((s) => s.getBackendSessionId);

  // Prefill de Hoy→Chat: una sugerencia/anticipación abre la conversación con el
  // composer pre-cargado (sin auto-enviar) vía `?q=`. Lo leemos UNA vez (estable
  // para el mount del composer) y limpiamos la URL para que un refresh no
  // re-prefilee. ChatScreen siempre monta en cliente (ChatRoute lo gatea), así
  // que leer window.location acá no rompe hidratación.
  const [initialText] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("q") ?? "";
  });
  // Limpieza de URL one-shot al montar: el prefill llega por NAVEGACIÓN (Hoy→Chat
  // con `?q=`), no por una interacción local; pertenece a un effect de mount, no a
  // un handler inexistente.
  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-event-handler
    if (initialText) window.history.replaceState(null, "", `/chat/${sessionId}`);
  }, [initialText, sessionId]);

  // Modo voz (ADR-029): la transcripción entra como un mensaje escrito más (los
  // mismos controles de crisis, topes y memoria) y, cuando el turno cierra
  // bien, la respuesta se lee en voz alta. Solo se leen los turnos hablados.
  // «Leer las respuestas» (Vos): con la preferencia prendida, la respuesta a un
  // mensaje escrito también se lee, a la velocidad de la cuenta.
  const token = useUserStore((s) => s.token);
  const me = useMe({ enabled: Boolean(token) });
  const speakReplies = me.data?.preferences?.speak_replies === true;
  const speakRepliesRef = useRef(speakReplies);
  speakRepliesRef.current = speakReplies;
  const voice = useVoice({
    onTranscript: async (text) => {
      // Otro envío ganó de mano (no debería: los envíos se deshabilitan durante
      // la toma). La toma no se pierde en silencio: se avisa.
      if (!session || stream.isStreaming) throw new VoiceError("voice_not_sent", VOICE_NOT_SENT);
      const userMessageId = appendUserMessage(sessionId, text);
      const outcome = await stream.send({ text, ...turnTarget() }, userMessageId);
      if (!outcome.started) {
        // Dos envíos en el mismo tick: el mensaje queda en error (con su
        // "Reintentar") en vez de colgado en "sending".
        setMessageStatus(sessionId, userMessageId, "error");
        throw new VoiceError("voice_not_sent", VOICE_NOT_SENT);
      }
      return spokenReply(
        useChatStore.getState().messages[sessionId] ?? [],
        userMessageId,
        outcome.finishReason,
      );
    },
  });
  const voiceBusy = isVoiceTakeBusy(voice.state);

  // Escape corta la lectura de una respuesta mientras suena.
  const speaking = voice.state.kind === "speaking";
  // Dejó de sonar: la próxima lectura puede ser otra (la de un turno nuevo).
  if (!speaking && listeningId !== null) setListeningId(null);
  const dismissVoice = voice.dismiss;
  useEffect(() => {
    if (!speaking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) dismissVoice();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [speaking, dismissVoice]);

  // El título de la pestaña dice qué charla es: vive en este dispositivo, así que lo
  // pone el cliente (la página trae uno genérico).
  const tabTitle = session ? conversationTitle(session, messages) : null;
  useEffect(() => {
    if (!tabTitle) return;
    const generic = document.title;
    const title = `${tabTitle} — ${siteConfig.name}`;
    document.title = title;
    return () => {
      if (document.title === title) document.title = generic;
    };
  }, [tabTitle]);

  // El aviso de copiar se va solo (como «Copiado» en el pie de la respuesta).
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // Los atajos del chat (`shortcuts.ts`). Escape solo se toma con una
  // respuesta en curso; si no, sigue su camino.
  useChatShortcuts({
    focus: () => {
      document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus();
    },
    sheet: () => {
      setShortcutsOpen(true);
    },
    new: () => {
      startChat(newChatMode);
    },
    copy: () => {
      const answer = (messages ?? []).findLast(
        (m) => m.role === "assistant" && m.status === "done",
      );
      if (!answer?.text) setNotice(COPY_NOTICE.empty);
      else
        void navigator.clipboard.writeText(plainText(answer.text)).then(
          () => setNotice(COPY_NOTICE.copied),
          () => setNotice(COPY_NOTICE.failed),
        );
    },
    stop: () => {
      if (!stream.isStreaming) return false;
      handleStop();
      return true;
    },
  });

  /**
   * Detener la respuesta. Si no había llegado nada, la pregunta queda en el
   * hilo como «Detenida», con «Mandar de nuevo». No vuelve al campo: el
   * backend sigue con el turno y lo guarda (`_chat_stream.py`, decisión 3), en
   * todos los modos, y una pregunta reescrita desde el campo saldría como
   * mensaje nuevo y lo duplicaría. Mandarla desde el hilo lo reemplaza.
   */
  function handleStop() {
    stream.cancel();
  }

  // Un arranque tocado en la tab Chat vacía (`useStartChat` con `send`) se
  // manda al abrir. Un tick después: con el montaje doble de StrictMode
  // manda solo el segundo; el primero se cancela con su timer. Solo se toma de la cola cuando
  // hay con qué mandarlo (`sendFirstRef`, que existe con sesión): si no, queda
  // y vence solo (`FIRST_MESSAGE_TTL_MS`), no se pierde en silencio. Va antes
  // del `return` temprano (regla de hooks) y llama a `handleSend` por ref.
  const sendFirstRef = useRef<((text: string) => void) | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      const send = sendFirstRef.current;
      if (!send) return;
      const text = takeFirstMessage(sessionId);
      if (text) send(text);
    }, 0);
    return () => clearTimeout(timer);
  }, [sessionId]);

  // `session` puede ser undefined si el guard del dispatcher no corrió todavía;
  // el dispatcher (ChatRoute) garantiza que acá siempre haya sesión.
  if (!session) return null;

  /**
   * Con qué modo y qué `session_id` sale el turno (`chatTurnTarget`). `mode`:
   * el de la respuesta que se repite, edita o sigue; en «Automático» no se usa
   * y el turno sale en `"auto"`, como el resto de la conversación, salvo con
   * `pinned` («Seguir»), que sale en `mode` igual.
   */
  function turnTarget(mode?: Mode, pinned = false) {
    if (!session) throw new Error("ChatScreen sin sesión");
    return chatTurnTarget(session, getBackendSessionId(sessionId), {
      autoEnabled,
      mode,
      pinned,
    });
  }

  /**
   * Manda el turno. Si el stream no arrancó (otro envío ganó en el mismo tick),
   * el mensaje queda en error, con su "Reintentar", en vez de colgado en "sending".
   *
   * `mode`: el modo fijo del turno (ver `turnTarget`). `drop`: cuántos turnos
   * guardados olvida el backend antes de responder (`drop_last_turns`, repetir
   * y editar); solo viaja si el turno va a la sesión del backend que los tiene.
   * `replaceStopped`: «Mandar de nuevo» una pregunta detenida
   * (`replace_stopped`): el backend reemplaza su turno solo si quedó guardado.
   * `previous`: el hilo antes de descartar; si el backend rechaza el reemplazo
   * (409 `session_ended`: la sesión ya cerró; 409 `turn_not_replaceable`: ese
   * intercambio no se puede cambiar), vuelve entero y la pregunta queda al
   * final para mandarla como mensaje nuevo, sin abrir otra sesión a escondidas.
   * `instruction`: la del botón que lo manda (una variante de «Repetir»,
   * «Seguir» después de detener), aparte de `text`.
   */
  const sendTurn = (
    text: string,
    messageId: string,
    opts: {
      mode?: Mode;
      pinned?: boolean;
      drop?: number;
      replaceStopped?: boolean;
      previous?: ChatUiMessage[];
      instruction?: ChatTurnInstruction;
    } = {},
  ) => {
    const target = turnTarget(opts.mode, opts.pinned);
    const drop = opts.drop ?? 0;
    const req = {
      text,
      ...target,
      ...(drop > 0 ? { drop_last_turns: drop } : {}),
      ...(opts.replaceStopped ? { replace_stopped: true } : {}),
      ...opts.instruction,
    };
    void stream.send(req, messageId).then((outcome) => {
      if (!outcome.started) {
        setMessageStatus(sessionId, messageId, "error");
        return;
      }
      // Solo la respuesta que acaba de cerrar bien (no la de un historial ni
      // texto a medias), una vez, y si la preferencia sigue prendida.
      if (speakRepliesRef.current) {
        const reply = spokenReply(
          useChatStore.getState().messages[sessionId] ?? [],
          messageId,
          outcome.finishReason,
        );
        if (reply) {
          setListeningId(null);
          voice.speakReply(reply);
        }
      }
      const sentMessage = useChatStore
        .getState()
        .messages[sessionId]?.find((m) => m.id === messageId);
      const code = sentMessage?.errorCode;
      if (opts.previous && code !== undefined && chatResendRejected(code)) {
        // Vuelve como mensaje nuevo, con su instrucción.
        undoRewind(sessionId, opts.previous, text, code, opts.instruction);
      }
    });
  };

  const handleSend = (text: string) => {
    // Un mensaje escrito corta la lectura que esté sonando, cancela un pedido
    // de permiso sin contestar y saca un aviso viejo de la voz (sin permiso,
    // error) de debajo de la conversación.
    voice.dismiss();
    // Con «Leer las respuestas», el envío es el gesto que deja sonar la respuesta.
    if (speakReplies) voice.unlock();
    // La cita, si hay, sale adelante como cita de markdown y se va del campo.
    const sent = withQuote(quote, text);
    setQuote(null);
    const userMessageId = appendUserMessage(sessionId, sent);
    // 1er turno → backendSessionId null (el backend crea la sesión); turnos
    // siguientes → el id real ya confirmado.
    sendTurn(sent, userMessageId);
  };

  // El arranque de la tab Chat vacía (ver `sendFirstRef`) sale con esto.
  sendFirstRef.current = handleSend;

  /**
   * Vuelve a preguntar desde `messageId`: descarta lo que vino después (en el
   * hilo local) y la manda otra vez, con `text` si se editó. Mismos guards que
   * el reintento: nada con otro envío ni con una toma de voz en curso.
   *
   * Sale en el modo en que se dio la respuesta que se reemplaza (o en el de la
   * conversación), o en «Automático» si la conversación está en «Automático»
   * (el backend sigue en el modo de la sesión al reemplazar), y le pide al
   * backend que olvide los turnos reemplazados (`resendPlan`, contados antes
   * de descartar). Si esos turnos quedaron en más de una sesión del backend
   * (una edición que cruza un cambio de modo), olvidar en una sola contaría
   * mal: la pregunta editada sale como mensaje nuevo, al final, y el hilo
   * queda como estaba.
   *
   * `variant`: «Más corta» o «Más detallada». La burbuja y el pedido siguen
   * diciendo la pregunta; la variante viaja aparte, como `instruction`.
   */
  const resendFrom = (messageId: string, text?: string, variant?: RepeatVariant) => {
    if (stream.isStreaming || voiceBusy) return;
    voice.dismiss();
    if (speakRepliesRef.current) voice.unlock();
    const list = messages ?? [];
    const backendId = getBackendSessionId(sessionId);
    const plan = resendPlan(list, messageId, backendId);
    // Una variante o una edición traen su instrucción (la edición, ninguna);
    // «Repetir» a secas conserva la que tenía: un «Seguí» sigue desde las
    // mismas palabras, no desde un final que la persona no leyó.
    const instruction = variant
      ? { instruction: variant }
      : text === undefined
        ? list.find((m) => m.id === messageId)?.instruction
        : undefined;
    if (plan.kind === "append") {
      const question = text ?? list.find((m) => m.id === messageId)?.text;
      if (!question) return;
      sendTurn(question, appendUserMessage(sessionId, question, instruction), { instruction });
      return;
    }
    const mode = plan.mode ?? session.mode;
    // Olvidar solo en la sesión que tiene esos turnos: si el turno sale sin
    // `session_id` (otro modo que el de la sesión), no hay nada que olvidar ahí.
    const sameSession = backendId !== null && turnTarget(mode).session_id === backendId;
    const sent = rewindToUserMessage(sessionId, messageId, text, instruction);
    if (sent !== null) {
      sendTurn(sent, messageId, {
        mode,
        drop: sameSession ? plan.drop : 0,
        previous: list,
        instruction,
      });
    }
  };

  /**
   * «Repetir»: la pregunta de la última respuesta, otra vez, en el mismo modo;
   * con una variante, «Más corta» o «Más detallada».
   */
  const handleRegenerate = (variant?: RepeatVariant) => {
    const list = messages ?? [];
    if (list.at(-1)?.role !== "assistant") return;
    const question = list.findLast((m) => m.role === "user");
    if (question) resendFrom(question.id, undefined, variant);
    // Elegida desde el menú: el pie con el menú se va con la respuesta, así
    // que el foco va al campo y no queda en el <body>.
    if (variant) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus(),
      );
    }
  };

  /**
   * «Seguir»: un turno nuevo que le pide seguir la respuesta cortada por largo
   * o detenida, en el modo de esa respuesta, también en «Automático»
   * (`pinned`): el clasificador vería solo «Seguí» y podría llevarlo a otro
   * modo, sin la respuesta que sigue (una de Bienestar, sin su contexto). Si
   * la respuesta no anotó su modo (una detenida), en «Automático» sale en
   * `"auto"`, con la sesión donde quedó.
   */
  const handleContinue = () => {
    if (stream.isStreaming || voiceBusy) return;
    voice.dismiss();
    if (speakRepliesRef.current) voice.unlock();
    const cut = (messages ?? []).findLast((m) => m.role === "assistant");
    const mode = cut?.mode ?? session.mode;
    // Se fija solo el modo que se sabe: una respuesta detenida no lo anota, y
    // su turno pudo quedar en otra sesión (la que se adoptó al cortar), en
    // otro modo. Fijar el de la conversación daría 409 contra esa sesión; en
    // «Automático», sin modo sabido, sale en `"auto"`.
    const pinned = cut?.mode !== undefined;
    // Detenida: la pregunta dice «Seguí»; desde dónde, aparte. Sin palabras
    // que citar, como una cortada por largo.
    const anchor = cut?.status === "canceled" ? continueAfterStopAnchor(cut.text) : "";
    if (anchor === "") {
      sendTurn(CONTINUE_TEXT, appendUserMessage(sessionId, CONTINUE_TEXT), { mode, pinned });
      return;
    }
    const instruction = { instruction: "continue", continue_after: anchor } as const;
    const label = CONTINUE_AFTER_STOP_LABEL;
    sendTurn(label, appendUserMessage(sessionId, label, instruction), {
      mode,
      pinned,
      instruction,
    });
  };

  /** «Citar»: el pasaje va al chip del campo y el foco, al campo. */
  const handleQuote = (passage: string) => {
    setQuote(passage);
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus(),
    );
  };

  /** ↑ con el campo vacío: abre la edición de la última pregunta. */
  const handleEditLast = () => {
    const question = (messages ?? []).findLast((m) => m.role === "user");
    if (!question) return;
    setEditRequest((prev) => ({ messageId: question.id, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  // El modo con que se ve: el elegido para los próximos mensajes. En
  // «Automático», el modo activo de la app, fijo: el fondo, el orbe y el campo
  // no cambian con cada respuesta (una de Bienestar no tiñe la pantalla); el
  // modo de cada respuesta lo dice su pie.
  const inAuto = autoEnabled && session.requestMode === AUTO_MODE;
  const tint = inAuto ? activeMode : displayMode(session);

  /**
   * Diseño nuevo: una sugerencia del inicio sale con su modo (en «Automático»,
   * en `"auto"`, como el resto) y la conversación sigue en él.
   */
  const handleSuggestion = (suggestion: ChatSuggestion) => {
    if (stream.isStreaming || voiceBusy) return;
    const mode = inAuto ? undefined : suggestion.mode;
    if (mode !== undefined && mode !== (session.requestMode ?? session.mode)) {
      setSessionMode(sessionId, mode);
    }
    // La que agenda no se manda sola: completa el campo.
    if (suggestion.writes) {
      setFill({ text: suggestion.text });
      return;
    }
    voice.dismiss();
    if (speakRepliesRef.current) voice.unlock();
    const id = appendUserMessage(sessionId, suggestion.text);
    sendTurn(suggestion.text, id, mode === undefined ? {} : { mode });
  };

  /**
   * «Escuchar» una respuesta, sin prender la lectura de todas; tocarlo otra vez la corta.
   * El audio gasta la cuota del día: se pide solo acá, y una vez por respuesta.
   */
  const listeningTo = speaking ? listeningId : null;
  const toggleListen = (message: ChatUiMessage) => {
    voice.dismiss();
    if (listeningTo === message.id) return;
    voice.unlock();
    setListeningId(message.id);
    voice.speakReply(message.text, { asked: true });
  };

  const handleRetry = (messageId: string) => {
    // No-op si ya hay un stream en vuelo: `stream.send` lo ignoraría por el guard
    // single-in-flight, pero el mensaje ya quedaría marcado "sending" sin que nada
    // lo cierre (ni done ni error) → burbuja colgada. Gateamos antes de tocar el
    // status para evitar ese estado huérfano.
    // Tampoco durante una toma de voz: el reintento la haría perder.
    if (stream.isStreaming || voiceBusy) return;
    const msg = (messages ?? []).find((m) => m.id === messageId);
    // Un 429 dijo cuánto esperar: antes de eso volvería a fallar.
    if (!msg || (msg.retryAt !== undefined && msg.retryAt > Date.now())) return;
    // Igual que un envío escrito: corta la lectura y cancela el pedido de permiso.
    voice.dismiss();
    if (speakRepliesRef.current) voice.unlock();
    // Detenida con el pedido aceptado (`replaceOnResend`): el backend guardó
    // ese turno en la sesión que dice la marca (la cabecera del 200, #634), en
    // cualquier modo y también en un chat nuevo. Lo mismo si se cortó la red a
    // mitad de la respuesta, o antes de saber si el pedido llegó
    // (`resendUnsure`: la sesión a la que salió). Mandarla de nuevo lo
    // reemplaza (`replace_stopped`) solo si sale a esa misma sesión y nada vino
    // después (fuera de lo que se llegó a leer de esa respuesta): si la persona
    // mandó otra cosa, olvidar el último turno borraría ese. Se mira la marca
    // y no el `errorCode`: un reintento que chocó con el 429 del lock cambia el
    // código, pero el turno guardado sigue ahí. Si el backend rechaza el reemplazo (409), el hilo vuelve como estaba
    // y queda como mensaje nuevo. `replace_stopped` y no `drop_last_turns: 1`:
    // el turno detenido pudo no guardarse (degradó, quedó vacío o se revirtió),
    // y el backend reemplaza solo si el último intercambio es esta pregunta; si
    // no, borraría el anterior, que la persona sigue viendo.
    //
    // Límites aceptados: una pregunta detenida que nunca se manda de nuevo
    // queda guardada en el backend; reemplazar no deshace lo que hicieron sus
    // tools (agenda, tareas). El backend compara solo `text`: con dos preguntas
    // iguales seguidas, si no se sabe si la segunda llegó, no se reemplaza nada
    // (`replacesOnResend`), y puede quedar dos veces.
    const list = messages ?? [];
    const at = list.indexOf(msg);
    const confirmed = turnTarget().session_id;
    const firstId = confirmed ? undefined : firstBackendIdOf(sessionId);
    // La única pregunta de una charla sin sesión confirmada va siempre con el reemplazo: allá
    // no hay otra, y la pestaña pudo cerrarse antes de marcarla.
    const only = list.every((m) => m === msg || (m.role === "assistant" && m.status === "error"));
    const replace =
      (firstId !== undefined && only) || replacesOnResend(list, messageId, confirmed ?? firstId);
    setMessageStatus(sessionId, messageId, "sending");
    // Una variante de «Repetir» o un «Seguir» se reintenta con su instrucción.
    sendTurn(msg.text, messageId, {
      ...(replace ? { replaceStopped: true, previous: list.slice(0, at) } : {}),
      instruction: msg.instruction,
    });
  };

  // Diseño nuevo (`FEATURES.newDesign`): la columna ancha con el compositor que
  // flota sobre el hilo, el inicio con las sugerencias por modo, la pila y el
  // abanico. Mismo hilo, mismas acciones y mismo flujo que la pantalla de siempre.
  if (FEATURES.newDesign) {
    const list = messages ?? [];
    return (
      <>
        <ChatLayout
          head={
            <ChatHead
              title={list.length > 0 ? conversationTitle(session, list) : null}
              sessionId={sessionId}
              onShortcuts={() => setShortcutsOpen(true)}
            />
          }
          dock={
            <>
              {voice.state.kind === "speaking" || voice.state.kind === "error" ? (
                <div className="y-chat-quote y-chat-voice" role="status">
                  <span>{voice.state.kind === "speaking" ? "Leyendo…" : voice.state.message}</span>
                  {/* «Parar» es una palabra: va en un botón de texto, no en el círculo
                      de un ícono (no entraba), y sin ícono (a 14 px el cuadrado de
                      «detener» se leía como una «o»). El aviso se cierra con la cruz. */}
                  {voice.state.kind === "speaking" ? (
                    <button
                      type="button"
                      className="y-btn y-btn-ghost y-btn-sm"
                      aria-label="Parar la lectura"
                      onClick={voice.dismiss}
                    >
                      Parar
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="y-icon-btn is-sm"
                      aria-label="Cerrar el aviso"
                      onClick={voice.dismiss}
                    >
                      <KitIcon name="cerrar" size={16} />
                    </button>
                  )}
                </div>
              ) : null}
              <Composer
                key={sessionId}
                draftKey={sessionId}
                onSend={handleSend}
                busy={stream.isStreaming}
                onStop={handleStop}
                initialText={initialText}
                fill={fill}
                // Corto: al lado del modo, en un celular, el largo se cortaba.
                placeholder="Escribí…"
                onEditLast={handleEditLast}
                quote={quote}
                onRemoveQuote={() => setQuote(null)}
                notice={notice}
                modeControl={<ModeControl sessionId={sessionId} />}
                showAiNotice={list.length === 0}
              />
            </>
          }
        >
          <MessageList
            messages={list}
            mode={tint}
            onRetry={handleRetry}
            isStreaming={stream.isStreaming}
            onSend={handleSend}
            sendDisabled={voiceBusy}
            onRegenerate={handleRegenerate}
            onContinue={handleContinue}
            onEdit={(messageId, text) => resendFrom(messageId, text)}
            onReuse={(text) => setFill({ text })}
            listen={{ id: listeningTo, toggle: toggleListen }}
            jump={jump}
            editRequest={editRequest}
            onModeClick={autoEnabled ? () => setModesOpen(true) : undefined}
            onTurnRunningChange={setTurnRunning}
            threadClassName="pt-4 pb-[calc(var(--composer-h)+var(--s4))]"
            jumpClassName="bottom-[calc(var(--composer-h)+var(--s3))] z-[3]"
            emptyState={
              <div className="y-chat-scroll" data-lenis-prevent>
                <ChatStart
                  mode={tint}
                  onSuggestion={handleSuggestion}
                  excludeId={sessionId}
                  disabled={stream.isStreaming || voiceBusy}
                />
              </div>
            }
          />
        </ChatLayout>
        <QuoteAction onQuote={handleQuote} />
        <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        {autoEnabled ? (
          <ModeSheet
            open={modesOpen}
            onClose={() => setModesOpen(false)}
            current={session.requestMode ?? session.mode}
            onAfterPick={(next) => setSessionMode(sessionId, next)}
            conversationOnly
          />
        ) : null}
        <ChatSlots sessionId={sessionId} />
      </>
    );
  }

  // `h-full`: calza exacto en el área de contenido del shell (que es de
  // altura fija con scroll interno); la `MessageList` scrollea adentro y el
  // composer queda anclado abajo, arriba de la tab bar. No declara `<main>`:
  // el landmark lo provee el AppShell. El wrapper exterior ancla el fondo
  // vivo a todo el ancho del área de contenido (no al max-w del hilo).
  return (
    <div className="relative isolate h-full">
      {/* Fondo vivo de Hablar (constellation, DESIGN.md §2.2), teñido por el
          modo de ESTA sesión — acá el modo preciso no es el global del
          onboarding sino el que el usuario eligió para la conversación. */}
      <LivingField variant="constellation" modeId={tint} />
      {/* A todo el ancho: cabecera, hilo y composer ocupan el área entera (el
          scroll anda sobre los márgenes) y cada uno centra su contenido en la
          columna del chat (`--col-chat`). */}
      <div className="flex h-full w-full flex-col">
        <ChatHeader mode={tint} busy={stream.isStreaming || turnRunning} />
        <MessageList
          messages={messages ?? []}
          mode={tint}
          onRetry={handleRetry}
          isStreaming={stream.isStreaming}
          onSend={handleSend}
          sendDisabled={voiceBusy}
          onRegenerate={handleRegenerate}
          onContinue={handleContinue}
          onEdit={(messageId, text) => resendFrom(messageId, text)}
          editRequest={editRequest}
          onModeClick={autoEnabled ? () => setModesOpen(true) : undefined}
          onTurnRunningChange={setTurnRunning}
        />
        <QuoteAction onQuote={handleQuote} />
        {/* `shrink-0`: el composer guarda su alto desde el primer frame; lo que
            cede espacio cuando crece (hasta su tope) es el hilo, no la página. */}
        <div className="shrink-0 px-4 pb-2">
          <div className="mx-auto w-full max-w-[var(--col-chat)]">
            <ChatComposer
              key={sessionId}
              draftKey={sessionId}
              onEditLast={handleEditLast}
              notice={notice}
              onSend={handleSend}
              busy={stream.isStreaming}
              onStop={handleStop}
              mode={tint}
              auto={inAuto}
              initialText={initialText}
              showNotice={(messages ?? []).length === 0}
              voice={{ state: voice.state, supported: voice.supported, onPress: voice.press }}
              quote={quote}
              onRemoveQuote={() => setQuote(null)}
              modeControl={
                <ChatModeButton
                  mode={tint}
                  requestMode={autoEnabled ? (session.requestMode ?? session.mode) : session.mode}
                  onOpenModes={autoEnabled ? () => setModesOpen(true) : undefined}
                />
              }
            />
          </div>
        </div>
      </div>
      <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {autoEnabled ? (
        <ModeSheet
          open={modesOpen}
          onClose={() => setModesOpen(false)}
          current={session.requestMode ?? session.mode}
          onAfterPick={(next) => setSessionMode(sessionId, next)}
          conversationOnly
        />
      ) : null}
    </div>
  );
}
