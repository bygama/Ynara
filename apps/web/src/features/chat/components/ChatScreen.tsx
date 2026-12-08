"use client";

import { useEffect, useState } from "react";
import { LivingField } from "@/components/ui/LivingField";
import { useActiveMode } from "@/hooks/useActiveMode";
import { VoiceError } from "@/lib/voice";
import { useBackendSessionStore } from "../backendSessions";
import { withQuote } from "../quote";
import { spokenReply } from "../spokenReply";
import { useChatStore } from "../store";
import { turnsToDrop } from "../turnsToDrop";
import { useChatShortcuts } from "../useChatShortcuts";
import { useChatStream } from "../useChatStream";
import { useStartChat } from "../useStartChat";
import { isVoiceTakeBusy, useVoice } from "../useVoice";
import { ChatComposer } from "./ChatComposer";
import { ChatHeader } from "./ChatHeader";
import { type EditRequest, MessageList } from "./MessageList";
import { QuoteAction } from "./QuoteAction";
import { ShortcutsSheet } from "./ShortcutsSheet";

const VOICE_NOT_SENT = "No pude mandar lo que dijiste. Probá de nuevo.";

/**
 * Lo que se manda al apretar «Seguir» en una respuesta cortada por largo. Se
 * ve como una pregunta más: es lo que la persona pidió.
 */
export const CONTINUE_TEXT = "Seguí desde donde quedaste.";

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
  // El pasaje citado con «Citar», que sale con el próximo mensaje.
  const [quote, setQuote] = useState<string | null>(null);
  // La hoja de atajos, el aviso de copiar y el pedido de editar con ↑.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editRequest, setEditRequest] = useState<EditRequest | null>(null);
  const startChat = useStartChat();
  const activeMode = useActiveMode();

  // Un solo stream en vuelo a la vez: el composer queda `busy` mientras
  // `isStreaming`, y el propio hook ignora un segundo `send()` concurrente.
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
  const voice = useVoice({
    onTranscript: async (text) => {
      // Otro envío ganó de mano (no debería: los envíos se deshabilitan durante
      // la toma). La toma no se pierde en silencio: se avisa.
      if (!session || stream.isStreaming) throw new VoiceError("voice_not_sent", VOICE_NOT_SENT);
      const userMessageId = appendUserMessage(sessionId, text);
      const outcome = await stream.send(
        { text, mode: session.mode, session_id: getBackendSessionId(sessionId) },
        userMessageId,
      );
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
      startChat(activeMode);
    },
    copy: () => {
      const answer = (messages ?? []).findLast(
        (m) => m.role === "assistant" && m.status === "done",
      );
      if (!answer?.text) setNotice(COPY_NOTICE.empty);
      else
        void navigator.clipboard.writeText(answer.text).then(
          () => setNotice(COPY_NOTICE.copied),
          () => setNotice(COPY_NOTICE.failed),
        );
    },
    stop: () => {
      if (!stream.isStreaming) return false;
      stream.cancel();
      return true;
    },
  });

  // session puede ser undefined si el guard del dispatcher no corrió todavía;
  // el dispatcher (ChatRoute) garantiza que acá siempre haya sesión.
  if (!session) return null;

  /**
   * Manda el turno. Si el stream no arrancó (otro envío ganó en el mismo tick),
   * el mensaje queda en error, con su "Reintentar", en vez de colgado en "sending".
   *
   * `_dropLastTurns`: cuántos turnos guardados tiene que olvidar el backend
   * antes de responder (repetir y editar, ver `turnsToDrop`). Todavía no viaja:
   * el schema del backend rechaza campos desconocidos (422) hasta que acepte
   * `drop_last_turns`. Ese día se suma al pedido:
   * `...(_dropLastTurns > 0 ? { drop_last_turns: _dropLastTurns } : {})`.
   */
  const sendTurn = (text: string, messageId: string, _dropLastTurns = 0) => {
    void stream
      .send({ text, mode: session.mode, session_id: getBackendSessionId(sessionId) }, messageId)
      .then((outcome) => {
        if (!outcome.started) setMessageStatus(sessionId, messageId, "error");
      });
  };

  const handleSend = (text: string) => {
    // Un mensaje escrito corta la lectura que esté sonando, cancela un pedido
    // de permiso sin contestar y saca un aviso viejo de la voz (sin permiso,
    // error) de debajo de la conversación.
    voice.dismiss();
    // La cita, si hay, sale adelante como cita de markdown y se va del campo.
    const sent = withQuote(quote, text);
    setQuote(null);
    const userMessageId = appendUserMessage(sessionId, sent);
    // 1er turno → backendSessionId null (el backend crea la sesión); turnos
    // siguientes → el id real ya confirmado.
    sendTurn(sent, userMessageId);
  };

  /**
   * Vuelve a preguntar desde `messageId`: descarta lo que vino después (en el
   * hilo local) y la manda otra vez, con `text` si se editó. Mismos guards que
   * el reintento: nada con otro envío ni con una toma de voz en curso.
   *
   * El backend arma el historial del modelo con los turnos que guardó de la
   * sesión: hasta que acepte `drop_last_turns`, lo descartado acá todavía le
   * llega al modelo. La cuenta se hace antes de descartar.
   */
  const resendFrom = (messageId: string, text?: string) => {
    if (stream.isStreaming || voiceBusy) return;
    voice.dismiss();
    const drop = turnsToDrop(messages ?? [], messageId);
    const sent = rewindToUserMessage(sessionId, messageId, text);
    if (sent !== null) sendTurn(sent, messageId, drop);
  };

  /** «Repetir»: la pregunta de la última respuesta, otra vez, en el mismo modo. */
  const handleRegenerate = () => {
    const list = messages ?? [];
    if (list.at(-1)?.role !== "assistant") return;
    const question = list.findLast((m) => m.role === "user");
    if (question) resendFrom(question.id);
  };

  /** «Seguir»: un turno nuevo que le pide seguir la respuesta cortada. */
  const handleContinue = () => {
    if (stream.isStreaming || voiceBusy) return;
    voice.dismiss();
    sendTurn(CONTINUE_TEXT, appendUserMessage(sessionId, CONTINUE_TEXT));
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

  const handleRetry = (messageId: string) => {
    // No-op si ya hay un stream en vuelo: `stream.send` lo ignoraría por el guard
    // single-in-flight, pero el mensaje ya quedaría marcado "sending" sin que nada
    // lo cierre (ni done ni error) → burbuja colgada. Gateamos antes de tocar el
    // status para evitar ese estado huérfano.
    // Tampoco durante una toma de voz: el reintento la haría perder.
    if (stream.isStreaming || voiceBusy) return;
    const msg = (messages ?? []).find((m) => m.id === messageId);
    if (!msg) return;
    // Igual que un envío escrito: corta la lectura y cancela el pedido de permiso.
    voice.dismiss();
    setMessageStatus(sessionId, messageId, "sending");
    sendTurn(msg.text, messageId);
  };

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
      <LivingField variant="constellation" modeId={session.mode} />
      {/* A todo el ancho: cabecera, hilo y composer ocupan el área entera (el
          scroll anda sobre los márgenes) y cada uno centra su contenido en la
          columna del chat (`--col-chat`). */}
      <div className="flex h-full w-full flex-col">
        <ChatHeader mode={session.mode} thinking={stream.isStreaming} />
        <MessageList
          messages={messages ?? []}
          mode={session.mode}
          onRetry={handleRetry}
          isStreaming={stream.isStreaming}
          onSend={handleSend}
          sendDisabled={voiceBusy}
          onRegenerate={handleRegenerate}
          onContinue={handleContinue}
          onEdit={(messageId, text) => resendFrom(messageId, text)}
          editRequest={editRequest}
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
              onStop={stream.cancel}
              mode={session.mode}
              initialText={initialText}
              showNotice={(messages ?? []).length === 0}
              voice={{ state: voice.state, supported: voice.supported, onPress: voice.press }}
              quote={quote}
              onRemoveQuote={() => setQuote(null)}
            />
          </div>
        </div>
      </div>
      <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
