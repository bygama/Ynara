"use client";

import { chatErrorCopy, chatPausedCopy } from "@ynara/shared-schemas";
import { Button } from "@/components/ui/Button";
import type { ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { useShowReasoningStore } from "@/stores/showReasoning";
import type { ChatUiMessage } from "../store";
import { AnswerFooter } from "./AnswerFooter";
import { Markdown } from "./Markdown";
import { MessageActions } from "./MessageActions";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { TypingIndicator } from "./TypingIndicator";

/**
 * Una burbuja de la conversación.
 *
 * - Usuario: derecha, en un contenedor liviano (superficie suave, sin borde
 *   ni color del modo: el modo solo tiñe el diamante y los nodos), texto plano.
 * - Assistant: izquierda, sin burbuja ni filete, markdown sanitizado.
 * - Error: burbuja de sistema con copy humano (mapeado de `errorCode`) +
 *   botón reintentar (el handler lo pasa el padre).
 * - Canceled: el parcial que alcanzó a llegar + "Respuesta cancelada" en el
 *   pie, para distinguirlo de una respuesta completa (el cancel sin ningún
 *   token descarta la burbuja en el store, así que acá siempre hay parcial).
 * - Anatomía de la respuesta: el texto, lo que hizo Ynara en una frase por
 *   acción (`MessageActions`) y un pie callado (`AnswerFooter`). Desde el
 *   placeholder (antes del primer token) el renglón del texto ya existe con el
 *   indicador de «pensando» adentro, y el pie ya ocupa su alto, invisible: el
 *   primer token reemplaza al indicador en el mismo lugar y nada salta.
 *
 * El cursor de streaming y el render token-a-token llegan en W3; acá el
 * status "streaming" se trata como texto parcial sin cursor.
 */
type Props = {
  message: ChatUiMessage;
  mode: ModeId;
  /** Reintentar el envío del mensaje del usuario que falló. */
  onRetry?: () => void;
  /** Hay una toma de voz en curso: reintentar ahora la haría perder. */
  retryDisabled?: boolean;
  /** Es la última respuesta de Ynara: su pie se ve siempre. */
  latest?: boolean;
  /** Ynara está pensando antes del primer token: el indicador va en el renglón del texto. */
  waiting?: boolean;
};

export function MessageBubble({
  message,
  mode,
  onRetry,
  retryDisabled = false,
  latest = false,
  waiting = false,
}: Props) {
  // Toggle display-only: SOLO decide si se renderiza el colapsable de
  // razonamiento (no controla el thinking del modelo). Se lee acá arriba, antes
  // de los early returns, para no romper el orden de hooks.
  const showReasoning = useShowReasoningStore((s) => s.enabled);

  if (message.status === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2">
        <div className="max-w-[85%] rounded-[var(--radius-md)] border border-[var(--color-error)] bg-[var(--color-error-soft)] px-4 py-2">
          <p className="text-body text-[var(--color-ink)]">{chatErrorCopy(message.errorCode)}</p>
        </div>
        {onRetry ? (
          <Button
            variant="ghost"
            onClick={onRetry}
            disabled={retryDisabled}
            className="min-h-11 px-2 py-0 text-body-sm [@media(pointer:fine)]:min-h-8"
          >
            Reintentar
          </Button>
        ) : null}
      </div>
    );
  }

  if (message.status === "degraded") {
    // IA no disponible (ADR-027): estado calmo/informativo, NO el rojo de error
    // (no es un fallo del turno del usuario). El anuncio a lectores de pantalla
    // lo hace la región viva PERSISTENTE de MessageList (un `role="status"`
    // recién montado acá no dispara el anuncio de forma confiable), por eso el
    // bubble es un div plano. El texto enlatado del backend ya se descartó en el
    // store; mostramos el copy honesto. El composer queda habilitado, así que el
    // usuario puede reintentar escribiendo de nuevo cuando la IA vuelva.
    return (
      <div className="flex flex-col items-start gap-2">
        <div className="max-w-[85%] rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-soft)] px-4 py-2">
          <p className="text-body-sm text-[var(--color-ink-soft)]">{chatPausedCopy()}</p>
        </div>
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div
          className={cn(
            "max-w-[85%] whitespace-pre-wrap rounded-[var(--radius-md)] bg-[var(--color-bg-soft)] px-4 py-2 text-body text-[var(--color-ink)]",
            message.status === "sending" && "opacity-70",
          )}
        >
          {message.text}
        </div>
      </div>
    );
  }

  // assistant (incluye "canceled": parcial + pie)
  const canceled = message.status === "canceled";
  const streaming = message.status === "streaming";
  return (
    <div className="group/turn flex justify-start">
      <div className="min-w-0 max-w-[85%] text-body text-[var(--color-ink)]">
        {showReasoning && message.reasoning && message.reasoning.length > 0 ? (
          <ThinkingDisclosure
            reasoning={message.reasoning}
            // "Pensando…" mientras el stream sigue abierto y la respuesta aún
            // no empezó; al llegar el primer token de la respuesta, colapsa.
            streaming={streaming && message.text.length === 0}
          />
        ) : null}
        {/* El renglón del texto: como mínimo una línea, aunque todavía no haya
            texto. Mientras Ynara piensa, el indicador ocupa ese renglón. */}
        <div className="min-h-[1lh]">
          {waiting && message.text.length === 0 ? (
            <TypingIndicator modeId={mode} />
          ) : (
            <Markdown>{message.text}</Markdown>
          )}
        </div>
        {message.actions && message.actions.length > 0 ? (
          <MessageActions actions={message.actions} />
        ) : null}
        <AnswerFooter
          text={message.text}
          streaming={streaming}
          canceled={canceled}
          latest={latest}
        />
      </div>
    </div>
  );
}
