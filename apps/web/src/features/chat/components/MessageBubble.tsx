"use client";

import { chatErrorCopy, chatPausedCopy } from "@ynara/shared-schemas";
import { Button } from "@/components/ui/Button";
import type { ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { useShowReasoningStore } from "@/stores/showReasoning";
import type { ChatUiMessage } from "../store";
import { useTurnPace } from "../useTurnPace";
import { AnswerFooter } from "./AnswerFooter";
import { Markdown } from "./Markdown";
import { MessageActions } from "./MessageActions";
import { TurnHead } from "./TurnHead";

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
 * - Anatomía de la respuesta: la cabecera del turno (`TurnHead`: «Pensando»,
 *   «Escribiendo», y al final el registro con el razonamiento), el texto, lo
 *   que hizo Ynara en una frase por acción (`MessageActions`) y un pie callado
 *   (`AnswerFooter`). La cabecera y el pie ocupan su alto desde el envío: nada
 *   salta cuando llegan las palabras.
 * - Revelado: el texto entra palabra por palabra (`useTurnPace`), con lo
 *   abierto cerrado mientras tanto. Hasta que termina de entrar el turno sigue
 *   en curso: el pie no se toca y las acciones esperan, así nada aparece debajo
 *   de una frase que todavía crece.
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
};

export function MessageBubble({
  message,
  mode,
  onRetry,
  retryDisabled = false,
  latest = false,
}: Props) {
  // Toggle display-only: SOLO decide si se renderiza el colapsable de
  // razonamiento (no controla el thinking del modelo). Se lee acá arriba, antes
  // de los early returns, para no romper el orden de hooks.
  const showReasoning = useShowReasoningStore((s) => s.enabled);
  // El ritmo del texto, también antes de los early returns. Cancelada o con
  // error se muestra entera: no sigue entrando algo que la persona cortó.
  const pace = useTurnPace(
    message.text,
    message.status === "canceled" || message.status === "error",
  );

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
  const revealing = pace.shown < message.text.length;
  const running = message.status === "streaming" || revealing;
  return (
    <div className="group/turn flex justify-start">
      <div className="min-w-0 max-w-[85%] text-body text-[var(--color-ink)]">
        <TurnHead
          modeId={mode}
          running={running}
          writing={message.text.length > 0}
          reasoning={showReasoning && message.reasoning ? message.reasoning : null}
        />
        <Markdown shown={pace.shown} settled={pace.settled}>
          {message.text}
        </Markdown>
        {!running && message.actions && message.actions.length > 0 ? (
          <MessageActions actions={message.actions} />
        ) : null}
        <AnswerFooter text={message.text} streaming={running} canceled={canceled} latest={latest} />
      </div>
    </div>
  );
}
