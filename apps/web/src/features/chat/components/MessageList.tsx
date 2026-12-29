"use client";

import { MAX_PERSISTED_MESSAGES_PER_SESSION } from "@ynara/core/features/chat";
import { CHAT_STOPPED_CODE, chatPausedCopy, chatResendRejected } from "@ynara/shared-schemas";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { afterDialogs } from "@/components/kit/afterDialogs";
import type { ModeId } from "@/components/ui/modes";
import { useLocalDay } from "@/hooks/useLocalDay";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { dayBreaks, dayLabel } from "../dayDivider";
import { finishJump, type MessageJump } from "../messageJump";
import type { RepeatVariant } from "../repeatVariants";
import type { ChatUiMessage } from "../store";
import { touchedLaterById, turnWrote } from "../turnEffects";
import { useChatAutoScroll } from "../useChatAutoScroll";
import { LONG_WAIT_SECONDS } from "../useRetryCountdown";
import { EmptyConversation } from "./EmptyConversation";
import { JumpToBottomButton } from "./JumpToBottomButton";
import { MessageBubble } from "./MessageBubble";
import { failureText } from "./TurnFailure";

/**
 * Lista de mensajes de la conversación (a11y + auto-scroll inteligente, §10 / PR #9).
 *
 * a11y del streaming: la respuesta del assistant NO se anuncia token a token.
 * En vez de un `aria-live` sobre toda la lista (que spameaba al lector con cada
 * delta), una región `sr-only` dedicada (`<output>`, role="status" nativo +
 * aria-live="polite" aria-atomic) anuncia el texto final UNA sola vez, al cerrar en
 * "done". `aria-busy` sobre el scroller marca que el contenido se actualiza.
 * No se roba el foco al terminar (la región es pasiva, nadie llama `.focus()`).
 *
 * Auto-scroll inteligente (`useChatAutoScroll`): sigue pegado al fondo mientras
 * estés cerca del fondo; si scrolleás arriba, pausa y aparece el botón "ir al
 * final". Es scroll nativo sobre este scroller propio (`data-lenis-prevent`),
 * coordinado con Lenis (#7): Lenis maneja el `<main>` —inerte en chat—, no este.
 *
 * Mientras Ynara piensa, lo que hace se ve en la cabecera del turno
 * (`TurnHead`), que no es una región viva: la misma región dedicada lo dice una
 * vez («Ynara está pensando») cuando el turno arranca, y después la respuesta.
 */
type Props = {
  messages: ChatUiMessage[];
  mode: ModeId;
  /** Reintentar el último mensaje del usuario que falló. */
  onRetry: (messageId: string) => void;
  /** True mientras hay un stream SSE abierto (viene de `useChatStream`). */
  isStreaming?: boolean;
  /** Callback para enviar un prompt sugerido desde el estado vacío. */
  onSend?: (text: string) => void;
  /**
   * Hay una toma de voz en curso: los prompts sugeridos y el reintento se
   * deshabilitan, porque un envío en el medio haría perder la toma.
   */
  sendDisabled?: boolean;
  /**
   * Repetir la última respuesta: la misma pregunta otra vez, en el mismo modo;
   * con una variante, «Más corta» o «Más detallada».
   */
  onRegenerate?: (variant?: RepeatVariant) => void;
  /** Pedirle a Ynara que siga la última respuesta, cortada por largo o detenida. */
  onContinue?: () => void;
  /** Mandar de nuevo una pregunta editada, descartando lo que vino después. */
  onEdit?: (messageId: string, text: string) => void;
  /** Llevar al campo, como mensaje nuevo, una pregunta que ya no se puede editar. */
  onReuse?: (text: string) => void;
  /** Escuchar una respuesta puntual (diseño nuevo) y cuál está sonando. */
  listen?: { id: string | null; toggle: (message: ChatUiMessage) => void };
  /** El mensaje al que hay que ir (un resultado de la búsqueda). */
  jump?: MessageJump | null;
  /** Abrir la edición de una pregunta desde el teclado (↑ en el campo vacío). */
  editRequest?: EditRequest | null;
  /**
   * Abre la hoja de modos desde el modo de una respuesta en «Automático»
   * (ADR-035). Sin esto (flag apagado), las respuestas no dicen su modo.
   */
  onModeClick?: () => void;
  /**
   * Si la última respuesta sigue en curso (stream abierto o texto entrando),
   * para que la cabecera no lata mientras tanto.
   */
  onTurnRunningChange?: (running: boolean) => void;
  /**
   * Diseño nuevo: el vacío propio (el inicio del chat) en lugar de
   * `EmptyConversation`, y los ajustes del hilo y del botón «Ir al final» para
   * el compositor que flota encima (`threadClassName`, `jumpClassName`).
   */
  emptyState?: ReactNode;
  threadClassName?: string;
  jumpClassName?: string;
};

/** Cuánto queda marcado el mensaje al que se llegó desde la búsqueda. */
const FOUND_MS = 2400;

/** Un pedido de editar una pregunta; `nonce` cambia en cada pedido. */
export type EditRequest = { messageId: string; nonce: number };

/**
 * El último mensaje de assistant "asentado" (terminal anunciable): cerró en
 * "done" o quedó "degraded" (IA no disponible, ADR-027). Ambos se anuncian por
 * la región viva persistente (`<output>` de abajo) — ese es el patrón CONFIABLE:
 * un `role="status"` recién montado en el bubble degradado no dispara el anuncio
 * de forma confiable en varios lectores, así que la región persistente es la
 * única fuente del anuncio. `canceled`/`error` NO se anuncian acá.
 */
function lastSettledAssistant(messages: ChatUiMessage[]): ChatUiMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "assistant" && (m.status === "done" || m.status === "degraded")) return m;
  }
  return undefined;
}

/**
 * Dónde termina cada turno que falló: la pregunta en error, o el parcial que
 * alcanzó a llegar después de ella. Devuelve, por id de la burbuja que cierra
 * el turno, la pregunta (su id, código y plazo de reintento).
 */
function failedTurnEnds(messages: ChatUiMessage[]): Map<string, ChatUiMessage> {
  const ends = new Map<string, ChatUiMessage>();
  messages.forEach((m, i) => {
    if (m.role !== "user" || m.status !== "error" || chatResendRejected(m.errorCode)) return;
    const next = messages[i + 1];
    const end = next?.role === "assistant" && next.status === "error" ? next : m;
    ends.set(end.id, m);
  });
  return ends;
}

/** Lo que suma la región viva al final de una respuesta cortada por largo. */
export const CUT_ANNOUNCEMENT = "Respuesta cortada.";

/** Lo que dice la región viva cuando un turno arranca. */
export const THINKING_ANNOUNCEMENT = "Ynara está pensando";

/**
 * El id de la respuesta que Ynara está pensando: el assistant más reciente en
 * "streaming" que todavía no acumuló texto (antes del primer token).
 */
function thinkingAssistantId(messages: ChatUiMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "assistant") return m.status === "streaming" && !m.text ? m.id : null;
  }
  return null;
}

export function MessageList({
  messages,
  mode,
  onRetry,
  isStreaming = false,
  onSend,
  sendDisabled = false,
  onRegenerate,
  onContinue,
  onEdit,
  onReuse,
  listen,
  jump = null,
  editRequest = null,
  onModeClick,
  onTurnRunningChange,
  emptyState,
  threadClassName,
  jumpClassName,
}: Props) {
  const scrollerRef = useRef<HTMLElement>(null);

  // El contenido "crece" al llegar un mensaje nuevo o al sumar un token al
  // último (su texto se alarga). La key captura ambos: dispara el pin del
  // auto-scroll sin re-evaluar en cada render que no cambió el contenido.
  // Funciona porque `appendStreamDelta` SOLO appendea (la longitud crece
  // estrictamente); una edición in-place al mismo largo no dispararía el pin,
  // pero el store no hace eso. `text?.length` es defensivo ante un text ausente.
  const last = messages.at(-1);
  const growthKey = `${messages.length}:${last?.id ?? ""}:${last?.text?.length ?? 0}`;

  const streamingFromStore = messages.some((m) => m.status === "streaming");
  // Combinamos el flag externo (hook) con el interno (store) para mayor robustez.
  const streaming = isStreaming || streamingFromStore;
  // La pregunta del turno en vuelo (enviándose o respondiéndose), o `null`.
  // Cuando sale una (enviar, reintentar, repetir, editar), el hilo baja y se
  // vuelve a pegar aunque la persona estuviera arriba: su pregunta y la
  // respuesta quedan a la vista.
  const inflight =
    streaming || messages.some((m) => m.status === "sending")
      ? (messages.findLast((m) => m.role === "user")?.id ?? null)
      : null;
  const { showJumpButton, jumpToBottom } = useChatAutoScroll(
    scrollerRef,
    growthKey,
    messages.length > 0,
    inflight,
  );

  // Un resultado de la búsqueda: cuando se cerró la hoja (que devuelve el foco a su
  // botón), el hilo va a ese mensaje, lo marca un momento y le deja el foco. Corre
  // después del hook de arriba, que al montar baja al último mensaje.
  const [foundId, setFoundId] = useState<string | null>(null);
  useEffect(() => {
    if (!jump) return undefined;
    return afterDialogs(() => {
      finishJump(jump);
      const target = scrollerRef.current?.querySelector<HTMLElement>(
        `[data-message="${CSS.escape(jump.messageId)}"]`,
      );
      if (!target) return;
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
      setFoundId(jump.messageId);
    });
  }, [jump]);
  useEffect(() => {
    if (foundId === null) return undefined;
    const timer = setTimeout(() => setFoundId(null), FOUND_MS);
    return () => clearTimeout(timer);
  }, [foundId]);

  // La última respuesta de Ynara: su pie se ve siempre; el de las viejas, callado.
  const latestAssistantId = messages.findLast((m) => m.role === "assistant")?.id;
  // Separadores de día: donde cambia el día entre dos mensajes.
  const today = useLocalDay();
  const breaks = dayBreaks(messages, today);
  // Las respuestas en «Automático» donde el modo cambió respecto de la
  // anterior: ahí el modo se ve siempre; en las demás, espera como «Copiar».
  const modeChanged = new Set<string>();
  let previousMode: ModeId | undefined;
  for (const m of messages) {
    if (m.role !== "assistant" || !m.mode) continue;
    if (m.auto && m.mode !== previousMode) modeChanged.add(m.id);
    previousMode = m.mode;
  }

  // Repetir, seguir y editar mandan un turno: esperan a que no haya otro en
  // curso ni una toma de voz, y dicen por qué.
  const blockedReason = streaming
    ? "Esperá a que Ynara termine de responder."
    : sendDisabled
      ? "Esperá a que termine la toma de voz."
      : undefined;

  // Solo la última respuesta, si es lo último del hilo y cerró, tiene sus
  // acciones: entera se repite; cortada por largo sigue (repetirla daría otra
  // cortada, y así el pie entra en una línea a 320 px).
  const tail = messages.at(-1);
  const tailDone = tail?.role === "assistant" && tail.status === "done";
  const tailCut = tailDone && tail.finishReason === "length";
  // Una respuesta que escribió algo (agendó, movió, borró) no se repite ni en
  // sus variantes: repetir descarta su registro pero no su efecto, y el turno
  // nuevo lo vuelve a hacer (#632, https://github.com/bygama/Ynara/issues/632).
  // Para otra cosa, la persona manda un mensaje nuevo.
  const tailRepeats = tailDone && !tailCut && !turnWrote(tail);
  // Sin respuesta porque la IA no estaba: la misma pregunta, otra vez.
  const tailDegraded = tail?.role === "assistant" && tail.status === "degraded" && !turnWrote(tail);
  // Por lo mismo, no se edita una pregunta si su respuesta o una posterior
  // escribió algo: editar descarta desde ahí y el turno nuevo lo rehace.
  const editLocked = new Set<string>();
  let wroteAfter = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role === "assistant" && turnWrote(m)) wroteAfter = true;
    if (m?.role === "user" && wroteAfter) editLocked.add(m.id);
  }
  // Detenida a mitad de camino por la persona: sigue, igual que una cortada.
  const tailStopped = tail?.role === "assistant" && tail.status === "canceled";
  const failures = failedTurnEnds(messages);
  // Lo que tocaron las respuestas posteriores: ahí «Deshacer» ya no va.
  const touchedLater = touchedLaterById(messages);

  // Región viva dedicada: anuncia el texto del assistant UNA vez al cerrar en
  // "done". Al montar, adopta el historial ya presente sin anunciarlo (no
  // relee la última respuesta cada vez que abrís la conversación).
  //
  // Ajuste de estado DURANTE el render (patrón oficial de React para "adjusting
  // state when a prop changes"): comparamos el id del último "done" contra el
  // que ya anunciamos y, si cambió, seteamos el nuevo anuncio en el mismo render
  // (sin efecto → sin render extra con valor stale). El primer render adopta el
  // historial presente sin anunciarlo (`initialDoneId` capturado una vez).
  //
  // Re-anuncio de texto idéntico: el lector de pantalla no re-lee un nodo
  // `aria-atomic` cuyo string no cambió. En vez del viejo truco "" → rAF → text,
  // un `key` que incrementa con cada nuevo "done" REMONTA el `<output>`: nodo
  // nuevo ⇒ el lector lo anuncia aunque el texto sea igual al anterior. Sin
  // efecto, sin rAF, sin render intermedio con la UI stale.
  //
  // El arranque de un turno se anuncia por la misma región, una vez por turno
  // («Ynara está pensando»): la cabecera visible no es región viva. Al montar
  // también se adopta sin anunciar un turno que ya estaba pensando.
  const [initial] = useState(() => ({
    settledId: lastSettledAssistant(messages)?.id ?? null,
    thinkingId: thinkingAssistantId(messages),
  }));
  const [announced, setAnnounced] = useState<{
    id: string | null;
    thinkingId: string | null;
    watchId: string | null;
    text: string;
    key: number;
  }>({
    id: initial.settledId,
    thinkingId: initial.thinkingId,
    watchId: null,
    text: "",
    key: 0,
  });
  // Los tres anuncios se juntan en un solo cambio de estado por render: dos
  // `setAnnounced` desde el mismo `announced` se pisarían.
  let next = announced;
  const say = (text: string) => {
    next = { ...next, text, key: next.key + 1 };
  };
  const thinkingId = thinkingAssistantId(messages);
  if (thinkingId !== null && thinkingId !== next.thinkingId) {
    next = { ...next, thinkingId };
    say(THINKING_ANNOUNCEMENT);
  }
  // Un turno que falla se dice una vez por la misma región (su línea no es una
  // alerta), y solo al fallar: se sigue la pregunta del turno en vuelo y se
  // anuncia si termina en error. Un fallo viejo que queda último (al descartar
  // lo que vino después) no se vuelve a decir, ni una pregunta detenida (la
  // detuvo la persona) o un reemplazo rechazado (vuelve el hilo).
  if (inflight !== null && inflight !== next.watchId) {
    next = { ...next, watchId: inflight };
  } else if (inflight === null && next.watchId !== null) {
    const watched = messages.find((m) => m.id === next.watchId);
    next = { ...next, watchId: null };
    if (
      watched?.status === "error" &&
      watched.errorCode !== CHAT_STOPPED_CODE &&
      !chatResendRejected(watched.errorCode)
    ) {
      const { retryAt } = watched;
      const long = retryAt !== undefined && retryAt - Date.now() > LONG_WAIT_SECONDS * 1000;
      say(failureText(watched.errorCode, retryAt, long));
    }
  }
  const settled = lastSettledAssistant(messages);
  if (settled && settled.id !== next.id) {
    // Un turno degradado tiene `text` vacío (el enlatado se descartó en el
    // store): anunciamos el copy honesto para que el lector de pantalla sepa que
    // la IA no respondió (honestidad también en a11y). Los "done" anuncian su
    // texto real.
    // Una respuesta cortada por largo lo dice al final: «Seguir» aparece en
    // el pie y el lector tiene que saber por qué.
    next = { ...next, id: settled.id };
    say(
      settled.status === "degraded"
        ? chatPausedCopy()
        : settled.finishReason === "length"
          ? `${settled.text} ${CUT_ANNOUNCEMENT}`
          : settled.text,
    );
  }
  if (next !== announced) setAnnounced(next);

  if (messages.length === 0) {
    if (emptyState !== undefined) return emptyState;
    return <EmptyConversation mode={mode} onSend={onSend ?? (() => {})} disabled={sendDisabled} />;
  }

  return (
    // Wrapper `relative` para anclar el botón flotante "ir al final" al área de
    // mensajes (abajo-centro, arriba del composer). `min-h-0` deja que el
    // scroller interno haga overflow dentro del flex del shell.
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* `data-lenis-prevent`: este es un scroller propio (la conversación), no
          el del shell. Evita que Lenis (§16 #7) capture el wheel/touch acá; el
          no-encadenado al `<main>` lo da el `overscroll-behavior: contain` que
          el stylesheet de Lenis aplica a `[data-lenis-prevent]`. El auto-scroll
          (useChatAutoScroll) escribe `scrollTop` nativo sobre este elemento. */}
      <section
        ref={scrollerRef}
        // `<section>` con nombre: es la región «Charla».
        // tabIndex=0: con el teclado se llega al hilo y se lo scrollea con las
        // flechas (WCAG 2.1.1). `jumpToBottom` también deja el foco acá, en
        // vez de dejarlo caer a <body>. El anillo de foco va por dentro
        // (`[data-thread]:focus-visible` en globals.css): por fuera lo
        // cortaría el shell.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: una región scrolleable tiene que poder recibir foco para scrollearse con el teclado (WCAG 2.1.1)
        tabIndex={0}
        aria-label="Charla"
        //
        // A todo el ancho (la rueda y el arrastre andan también sobre los
        // márgenes, en escritorio); la columna de 560 px va adentro. `pt-10`:
        // el primer mensaje cae a la misma altura que la línea del chat vacío.
        //
        // El borde de abajo se funde solo cuando hay contenido debajo
        // (`thread-fade` en globals.css, que sigue a `--thread-under`).
        //
        // `relative`: lo absoluto del hilo (las regiones vivas `sr-only` del
        // pie de cada respuesta) se ancla acá y queda dentro del recorte del
        // scroll; anclado al wrapper, se salía y volvía scrolleable al `<main>`.
        className={cn(
          "thread-fade relative flex-1 overflow-y-auto px-4 pt-10 pb-4",
          threadClassName,
        )}
        aria-busy={streaming}
        data-lenis-prevent
        data-thread=""
      >
        <div className="mx-auto flex w-full max-w-[var(--col-chat)] flex-col gap-4">
          {FEATURES.newDesign && messages.length >= MAX_PERSISTED_MESSAGES_PER_SESSION ? (
            <p className="py-2 text-center text-body-sm text-[var(--color-ink-soft)]">
              De una charla larga se guardan los últimos {MAX_PERSISTED_MESSAGES_PER_SESSION}{" "}
              mensajes. Los de antes se van de este dispositivo.
            </p>
          ) : null}
          {messages.map((message) => {
            const failedQuestion = failures.get(message.id);
            // El reintento va donde termina el turno; el de «Mandar» (sesión
            // cerrada), en su pregunta.
            const retryId =
              failedQuestion?.id ??
              (message.role === "user" && chatResendRejected(message.errorCode)
                ? message.id
                : undefined);
            return (
              // `tabIndex={-1}`: recibe el foco al llegar desde la búsqueda.
              <div
                key={message.id}
                data-message={message.id}
                data-found={foundId === message.id || undefined}
                tabIndex={-1}
                className="y-chat-msg flex flex-col gap-4"
              >
                {breaks.has(message.id) ? (
                  <p className="py-2 text-center text-body-sm text-[var(--color-ink-soft)]">
                    {dayLabel(breaks.get(message.id) ?? 0, today)}
                  </p>
                ) : null}
                <MessageBubble
                  message={message}
                  mode={mode}
                  failure={failedQuestion}
                  onRetry={retryId === undefined ? undefined : () => onRetry(retryId)}
                  retryDisabled={sendDisabled}
                  latest={message.id === latestAssistantId}
                  onRegenerate={
                    (tailRepeats || tailDegraded) && message.id === tail?.id
                      ? onRegenerate
                      : undefined
                  }
                  onContinue={
                    (tailCut || tailStopped) && message.id === tail.id ? onContinue : undefined
                  }
                  onEdit={
                    onEdit &&
                    message.role === "user" &&
                    message.status === "done" &&
                    !editLocked.has(message.id)
                      ? (text) => onEdit(message.id, text)
                      : undefined
                  }
                  onReuse={editLocked.has(message.id) ? onReuse : undefined}
                  listen={
                    listen && message.role === "assistant" && message.status === "done"
                      ? { on: listen.id === message.id, toggle: () => listen.toggle(message) }
                      : undefined
                  }
                  blockedReason={blockedReason}
                  touchedLater={touchedLater.get(message.id)}
                  editNonce={editRequest?.messageId === message.id ? editRequest.nonce : undefined}
                  onModeClick={message.auto ? onModeClick : undefined}
                  modeQuiet={message.id !== latestAssistantId && !modeChanged.has(message.id)}
                  onRunningChange={
                    message.id === latestAssistantId ? onTurnRunningChange : undefined
                  }
                />
              </div>
            );
          })}
        </div>
      </section>

      {/* Región viva dedicada (visualmente oculta): el lector de pantalla
          anuncia acá la respuesta final, una sola vez, al cerrar el stream.
          `<output>` aporta role="status" nativo (semántica más confiable que
          role="status" manual); aria-live/atomic explícitos para garantizarlo. */}
      <output key={announced.key} className="sr-only" aria-live="polite" aria-atomic="true">
        {announced.text}
      </output>

      <JumpToBottomButton
        visible={showJumpButton}
        onClick={jumpToBottom}
        className={jumpClassName}
      />
    </div>
  );
}
