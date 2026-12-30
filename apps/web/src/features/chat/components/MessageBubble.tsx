"use client";

import {
  CHAT_STOPPED_CODE,
  chatErrorCopy,
  chatPausedCopy,
  chatResendRejected,
} from "@ynara/shared-schemas";
import { type ClipboardEvent, useEffect } from "react";
import type { ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { useShowReasoningStore } from "@/stores/showReasoning";
import type { RepeatVariant } from "../repeatVariants";
import type { ChatUiMessage, TurnActivity } from "../store";
import { countedSteps } from "../turnEffects";
import { useTurnPace } from "../useTurnPace";
import { MemoryRefs } from "../v2/MemoryRefs";
import { AnswerFooter } from "./AnswerFooter";
import { Markdown } from "./Markdown";
import { MessageActions } from "./MessageActions";
import { QuestionBubble } from "./QuestionBubble";
import { TurnFailure } from "./TurnFailure";
import { TurnHead } from "./TurnHead";
import { TEXT_ACTION } from "./textAction";

/**
 * Una burbuja de la conversación.
 *
 * - Usuario: derecha, en un contenedor liviano (superficie suave, sin borde
 *   ni color del modo: el modo solo tiñe el diamante y los nodos), texto plano.
 * - Assistant: izquierda, sin burbuja ni filete, markdown sanitizado.
 * - Error: el turno termina en calma, en el lugar de la respuesta: la pregunta
 *   sigue a la vista y debajo una línea con lo que pasó y «Reintentar»
 *   (`TurnFailure`). Si alcanzó a llegar un parcial, se ve y la línea va
 *   debajo de él. `failure` dice qué burbuja cierra el turno (lo decide la
 *   lista) y `onRetry`, el reintento.
 * - Canceled: el parcial que alcanzó a llegar + «Respuesta detenida» en el
 *   pie, para distinguirlo de una respuesta completa, y «Seguir» en la última
 *   (detenida antes del primer token, la pregunta vuelve al campo).
 * - Anatomía de la respuesta: la cabecera del turno (`TurnHead`: «Pensando»,
 *   el verbo de la tool que corre, «Escribiendo», y al final el registro con el razonamiento), el texto, lo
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
   * Es la última respuesta de Ynara (su pie se ve siempre). Las acciones de una
   * pregunta, aun la última, aparecen al pasar, al enfocar o al tocarla.
   */
  latest?: boolean;
  /** Repetir esta respuesta (solo la última, cerrada entera), tal cual o con una variante. */
  onRegenerate?: ((variant?: RepeatVariant) => void) | undefined;
  /** Seguir esta respuesta, cortada por largo (solo la última). */
  onContinue?: (() => void) | undefined;
  /** Editar y volver a mandar esta pregunta. */
  onEdit?: ((text: string) => void) | undefined;
  /** No se puede editar porque Ynara ya hizo algo: llevarla al campo como mensaje nuevo. */
  onReuse?: ((text: string) => void) | undefined;
  /** Escuchar esta respuesta en voz alta (diseño nuevo). */
  listen?: { on: boolean; toggle: () => void } | undefined;
  /**
   * Por qué las acciones que mandan algo esperan (un envío o una toma de voz
   * en curso), o nada si no esperan.
   */
  blockedReason?: string | undefined;
  /** Los ids que tocó una respuesta posterior (ver `MessageActions`). */
  touchedLater?: ReadonlySet<string> | undefined;
  /** Cambia cuando se pide editar esta pregunta desde el teclado. */
  editNonce?: number | undefined;
  /**
   * La respuesta se dio en «Automático»: su pie dice el modo que eligió Ynara
   * y tocarlo abre la hoja de modos.
   */
  onModeClick?: (() => void) | undefined;
  /** El modo de esta respuesta es el mismo que el de la anterior (ver `AnswerFooter`). */
  modeQuiet?: boolean;
  /**
   * Esta burbuja cierra un turno que falló: el código y el plazo del
   * reintento son los de la pregunta (`TurnFailure`).
   */
  failure?: Pick<ChatUiMessage, "errorCode" | "retryAt"> | undefined;
  /**
   * Avisa si el turno sigue en curso: el stream abierto o el texto todavía
   * entrando. Lo usa la cabecera de la pantalla, que no late mientras tanto.
   */
  onRunningChange?: ((running: boolean) => void) | undefined;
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

/**
 * Lo que hace Ynara en este turno, para la cabecera. Con el stream abierto, lo
 * que dijo el último evento (`activity`); cerrado, el texto que todavía entra.
 */
function activityOf(message: ChatUiMessage): TurnActivity {
  if (message.status === "streaming" && message.activity) return message.activity;
  return message.text.length > 0 || message.status !== "streaming"
    ? { kind: "writing" }
    : { kind: "thinking" };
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
  onReuse,
  listen,
  blockedReason,
  touchedLater,
  editNonce,
  onModeClick,
  modeQuiet = false,
  failure,
  onRunningChange,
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
  // El turno sigue hasta que termina de entrar su texto, no hasta que cierra
  // el stream (las palabras siguen apareciendo después del último token).
  const running =
    message.role === "assistant" &&
    (message.status === "streaming" || pace.shown < message.text.length);
  useEffect(() => {
    if (!onRunningChange) return undefined;
    onRunningChange(running);
    return () => onRunningChange(false);
  }, [running, onRunningChange]);

  // 409 `session_ended` o `turn_not_replaceable`: se quiso repetir o editar
  // algo que el backend no deja reemplazar. No es un fallo: la pregunta sigue
  // a la vista, con su texto, y una línea calma ofrece mandarla como mensaje nuevo (el reintento sale sin
  // olvidar turnos, y el backend abre otra sesión).
  if (
    message.status === "error" &&
    message.role === "user" &&
    chatResendRejected(message.errorCode)
  ) {
    return (
      <div className="flex flex-col items-end gap-1">
        <QuestionBubble message={{ ...message, status: "done" }} />
        <div className="flex min-w-0 items-center gap-1">
          <p className="min-w-0 text-body-sm text-[var(--color-ink-soft)]">
            {chatErrorCopy(message.errorCode)}
          </p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              disabled={retryDisabled}
              className={cn(
                TEXT_ACTION,
                "text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
              )}
            >
              Mandar
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  // La pregunta de un turno que falló: se ve como cualquier pregunta y, si no
  // llegó ningún parcial, el final del turno va justo debajo, del lado de la
  // respuesta. La pregunta ya deja 24 px para su fila de acciones: entre las
  // dos van solo 4 px (antes 16, y «Detenida» quedaba a 46 px del globo), los
  // que el toque extendido de «Mandar de nuevo» (`TEXT_ACTION`) se mete hacia
  // arriba sin tapar «Copiar» ni «Editar».
  if (message.status === "error" && message.role === "user") {
    return (
      <div className="flex flex-col gap-1">
        <QuestionBubble message={{ ...message, status: "done" }} />
        {failure ? (
          <TurnFailure
            errorCode={failure.errorCode}
            retryAt={failure.retryAt}
            onRetry={onRetry}
            retryDisabled={retryDisabled}
            // Detenida por la persona: no falló, se manda otra vez.
            {...(failure.errorCode === CHAT_STOPPED_CODE ? { retryLabel: "Mandar de nuevo" } : {})}
          />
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
    // store; mostramos el copy honesto y «Reintentar», que vuelve a mandar la misma
    // pregunta cuando la IA vuelva.
    return (
      <div className="flex flex-col items-start gap-2">
        <div className="max-w-[85%] rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-soft)] px-4 py-2">
          <p className="text-body-sm text-[var(--color-ink-soft)]">{chatPausedCopy()}</p>
        </div>
        {onRegenerate ? (
          <button
            type="button"
            onClick={() => onRegenerate()}
            disabled={Boolean(blockedReason)}
            className={cn(
              TEXT_ACTION,
              "-ml-2 text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
            )}
          >
            Reintentar
          </button>
        ) : null}
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <QuestionBubble
        message={message}
        onEdit={onEdit}
        onReuse={onReuse}
        editBlockedReason={blockedReason}
        editNonce={editNonce}
      />
    );
  }

  // assistant (incluye "canceled": parcial + pie, y "error": parcial + el
  // final del turno que falló)
  const canceled = message.status === "canceled";
  const failed = message.status === "error";
  return (
    <div className="group/turn flex justify-start">
      <div className="w-full min-w-0 text-body text-[var(--color-ink)]">
        {/* Cada respuesta con el modo en que se dio. En «Automático» el orbe
            no cambia de color al llegar la respuesta: el modo lo dice el pie. */}
        <TurnHead
          modeId={message.auto ? mode : (message.mode ?? mode)}
          running={running}
          activity={activityOf(message)}
          reasoning={showReasoning && message.reasoning ? message.reasoning : null}
          steps={countedSteps(message)}
          workMs={message.workMs}
          failed={failed}
        />
        <div data-answer="" onCopy={copyAsPlainText}>
          <Markdown shown={pace.shown} settled={pace.settled}>
            {message.text}
          </Markdown>
        </div>
        {/* Llegan con el cierre del stream, a veces antes de que termine de
            revelarse el texto: ocupan su lugar desde ahí, invisibles, así al
            terminar el pie no se corre. */}
        {message.actions && message.actions.length > 0 ? (
          <MessageActions
            actions={message.actions}
            touchedLater={touchedLater}
            pending={running}
            answer={message.text}
            latest={latest}
          />
        ) : null}
        {/* Diseño nuevo: «Tenía a mano N recuerdos», plegado, cuando la respuesta
            terminó de entrar (DESIGN.md §12). */}
        {FEATURES.newDesign && !running && message.memoryRefs?.length ? (
          <MemoryRefs refs={message.memoryRefs} />
        ) : null}
        {failed ? (
          <TurnFailure
            errorCode={failure?.errorCode ?? message.errorCode}
            retryAt={failure?.retryAt}
            onRetry={onRetry}
            retryDisabled={retryDisabled}
          />
        ) : (
          <AnswerFooter
            text={message.text}
            streaming={running}
            canceled={canceled}
            leftScreen={message.leftScreen === true}
            cut={message.finishReason === "length"}
            latest={latest}
            onRegenerate={onRegenerate}
            onContinue={onContinue}
            actionsDisabled={Boolean(blockedReason)}
            answeredIn={onModeClick ? message.mode : undefined}
            onModeClick={onModeClick}
            modeQuiet={modeQuiet}
            listen={listen}
            at={FEATURES.newDesign ? message.at : undefined}
          />
        )}
      </div>
    </div>
  );
}
