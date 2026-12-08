"use client";

import { chatErrorCopy, chatPausedCopy } from "@ynara/shared-schemas";
import type { ClipboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import type { ModeId } from "@/components/ui/modes";
import { useShowReasoningStore } from "@/stores/showReasoning";
import type { ChatUiMessage } from "../store";
import { useTurnPace } from "../useTurnPace";
import { AnswerFooter } from "./AnswerFooter";
import { Markdown } from "./Markdown";
import { MessageActions } from "./MessageActions";
import { QuestionBubble } from "./QuestionBubble";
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
 * - Acciones del turno: la pregunta se copia y se edita (`QuestionBubble`); la
 *   última respuesta se repite y, si cortó por largo, sigue (`AnswerFooter`).
 *   Un pasaje de una respuesta se puede citar (`QuoteAction` lee el
 *   `data-answer`) y copiar una selección de la respuesta deja texto plano.
 */
type Props = {
  message: ChatUiMessage;
  mode: ModeId;
  /** Reintentar el envío del mensaje del usuario que falló. */
  onRetry?: () => void;
  /** Hay una toma de voz en curso: reintentar ahora la haría perder. */
  retryDisabled?: boolean;
  /**
   * Es la última respuesta de Ynara (su pie se ve siempre) o la última
   * pregunta (en táctil, sus acciones se ven siempre).
   */
  latest?: boolean;
  /** Repetir esta respuesta (solo la última, cerrada entera). */
  onRegenerate?: (() => void) | undefined;
  /** Seguir esta respuesta, cortada por largo (solo la última). */
  onContinue?: (() => void) | undefined;
  /** Editar y volver a mandar esta pregunta. */
  onEdit?: ((text: string) => void) | undefined;
  /**
   * Por qué las acciones que mandan algo esperan (un envío o una toma de voz
   * en curso), o nada si no esperan.
   */
  blockedReason?: string | undefined;
  /** Cambia cuando se pide editar esta pregunta desde el teclado. */
  editNonce?: number | undefined;
};

/**
 * Copiar una selección dentro de la respuesta deja solo texto plano: pegada
 * en otro lado no arrastra la letra ni los colores de Ynara.
 */
function copyAsPlainText(event: ClipboardEvent<HTMLElement>) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  event.clipboardData.setData("text/plain", selection.toString());
  event.preventDefault();
}

export function MessageBubble({
  message,
  mode,
  onRetry,
  retryDisabled = false,
  latest = false,
  onRegenerate,
  onContinue,
  onEdit,
  blockedReason,
  editNonce,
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
      <QuestionBubble
        message={message}
        onEdit={onEdit}
        editBlockedReason={blockedReason}
        latest={latest}
        editNonce={editNonce}
      />
    );
  }

  // assistant (incluye "canceled": parcial + pie)
  const canceled = message.status === "canceled";
  const revealing = pace.shown < message.text.length;
  const running = message.status === "streaming" || revealing;
  return (
    <div className="group/turn flex justify-start">
      <div className="w-full min-w-0 text-body text-[var(--color-ink)]">
        <TurnHead
          modeId={mode}
          running={running}
          writing={message.text.length > 0}
          reasoning={showReasoning && message.reasoning ? message.reasoning : null}
        />
        <div data-answer="" onCopy={copyAsPlainText}>
          <Markdown shown={pace.shown} settled={pace.settled}>
            {message.text}
          </Markdown>
        </div>
        {!running && message.actions && message.actions.length > 0 ? (
          <MessageActions actions={message.actions} />
        ) : null}
        <AnswerFooter
          text={message.text}
          streaming={running}
          canceled={canceled}
          cut={message.finishReason === "length"}
          latest={latest}
          onRegenerate={onRegenerate}
          onContinue={onContinue}
          actionsDisabled={Boolean(blockedReason)}
        />
      </div>
    </div>
  );
}
