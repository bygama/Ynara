"use client";

import { Sheet } from "@/components/ui/Sheet";
import { OPTION } from "@/features/chat/components/ConversationSheet";
import { cn } from "@/lib/cn";
import type { Task } from "../api";

type Props = {
  /** La tarea de la hoja, o `null` con la hoja cerrada. */
  task: Task | null;
  /** Se abrió con el teclado: aparece sin animar. */
  instant?: boolean;
  onClose: () => void;
  onDelete: (task: Task) => void;
};

/**
 * Las opciones de una prioridad, en una hoja (lo que no entra en la fila,
 * skill ynara-interfaz §2), como las de una conversación. Hoy es solo
 * «Borrar»: no pregunta antes porque el aviso trae «Deshacer».
 */
export function TaskSheet({ task, instant = false, onClose, onDelete }: Props) {
  return (
    <Sheet open={task !== null} onClose={onClose} title={task?.title ?? ""} instant={instant}>
      <ul aria-label="Opciones de la tarea" className="-mx-4 flex flex-col">
        <li>
          <button
            type="button"
            className={cn(OPTION, "text-[var(--color-error)]")}
            onClick={() => task && onDelete(task)}
          >
            Borrar
          </button>
        </li>
      </ul>
    </Sheet>
  );
}
