"use client";

import { MAX_PINNED_SESSIONS } from "@ynara/core/features/chat";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { cn } from "@/lib/cn";

/** El título como lo cita la pregunta de borrar: 40 caracteres como mucho. */
function quoted(title: string): string {
  return title.length > 40 ? `${title.slice(0, 39)}…` : title;
}

/** Lo que dice la pregunta de borrar, debajo del título. */
export const DELETE_DESCRIPTION =
  "Se borra de este dispositivo y no se puede recuperar. Lo que Ynara ya guardó sigue en Memoria.";

/** La nota de «Fijar» cuando ya hay el máximo de fijadas. */
export const PIN_LIMIT_NOTE = `Hasta ${MAX_PINNED_SESSIONS} fijadas`;

/** Una opción de una hoja de opciones: fila de 44 px, apretada al tocar. */
export const OPTION =
  "flex min-h-11 w-full touch-manipulation items-center justify-between gap-4 rounded-[var(--radius-md)] px-4 text-left text-body transition-[background-color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] active:scale-[0.97] active:duration-[var(--duration-instant)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--color-fill-hover)]";

type Props = {
  /** La conversación de la hoja, o `null` con la hoja cerrada. */
  conversation: { id: string; title: string; pinned: boolean } | null;
  /** Se puede fijar una más (no se llegó al máximo). */
  canPin: boolean;
  /** Se abrió con el teclado: aparece sin animar. */
  instant?: boolean;
  onClose: () => void;
  onRename: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
};

/**
 * Las opciones de una conversación, en una hoja (lo que no entra en la fila):
 * «Renombrar» (en el lugar de la fila), «Fijar» o «Quitar de las fijadas» y
 * «Borrar», que antes pregunta en la misma hoja, nombrando la conversación.
 * Al llegar al máximo de fijadas, «Fijar» se ve apagado y dice por qué.
 */
export function ConversationSheet({
  conversation,
  canPin,
  instant = false,
  onClose,
  onRename,
  onTogglePin,
  onDelete,
}: Props) {
  const [confirming, setConfirming] = useState(false);
  const noteId = useId();
  const close = () => {
    setConfirming(false);
    onClose();
  };
  const title = conversation?.title ?? "";
  const pinOff = conversation !== null && !conversation.pinned && !canPin;

  return (
    <Sheet
      open={conversation !== null}
      onClose={close}
      title={confirming ? `¿Borrar «${quoted(title)}»?` : title}
      description={confirming ? DELETE_DESCRIPTION : undefined}
      instant={instant}
    >
      {confirming ? (
        <div className="flex flex-col gap-3 sm:flex-row-reverse">
          <Button
            variant="secondary"
            fullWidth
            onClick={() => {
              setConfirming(false);
              onDelete();
            }}
            className="border-[var(--color-error)] text-[var(--color-error)] hover:bg-[var(--color-error-soft)]"
          >
            Borrar
          </Button>
          {/* La pregunta abre en la respuesta segura. */}
          <Button variant="ghost" fullWidth onClick={close} autoFocus>
            Cancelar
          </Button>
        </div>
      ) : (
        <ul aria-label="Opciones de la conversación" className="-mx-4 flex flex-col">
          <li>
            <button type="button" className={OPTION} onClick={onRename}>
              Renombrar
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-disabled={pinOff || undefined}
              aria-describedby={pinOff ? noteId : undefined}
              className={cn(OPTION, pinOff && "cursor-default text-[var(--color-ink-soft)]")}
              onClick={pinOff ? undefined : onTogglePin}
            >
              {conversation?.pinned ? "Quitar de las fijadas" : "Fijar"}
              {pinOff ? (
                <span id={noteId} className="text-body-sm text-[var(--color-ink-soft)]">
                  {PIN_LIMIT_NOTE}
                </span>
              ) : null}
            </button>
          </li>
          <li>
            <button
              type="button"
              className={cn(OPTION, "text-[var(--color-error)]")}
              onClick={() => setConfirming(true)}
            >
              Borrar
            </button>
          </li>
        </ul>
      )}
    </Sheet>
  );
}
