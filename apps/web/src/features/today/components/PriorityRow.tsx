import { type CSSProperties, useState } from "react";
import { RowOptionsButton } from "@/features/chat/components/RowOptionsButton";
import { cn } from "@/lib/cn";
import type { Task } from "../api";
import { formatTaskMeta } from "../format";

type Props = {
  task: Task;
  /** Para decir el día cuando la tarea no es de hoy. */
  now: Date;
  onToggle: (task: Task) => void;
  /** Índice en la lista, para el stagger de entrada (§8.2). */
  index: number;
  /** Entra escalonada. Vale lo que traiga al montarse la fila. */
  enter?: boolean;
  /** La hoja de opciones de esta tarea está abierta. */
  optionsOpen: boolean;
  /** `byKeyboard`: se apretó con el teclado (la hoja aparece sin animar). */
  onOptions: (task: Task, byKeyboard: boolean) => void;
};

/**
 * Una prioridad del día (wireframe 06): el check a la izquierda (toggle
 * pending↔done) + el título + la meta "14:00 · 45 min" / "09:15 · completada".
 * Hecha → título atenuado. El check es un `checkbox` accesible; el toggle es
 * optimista (lo maneja el hook en la sección).
 *
 * Lo demás (por ahora, borrar) va en la hoja de opciones de la tarea: el «⋯» al
 * final, como en las conversaciones, aparece al pasar o al enfocar la fila con
 * puntero fino y se ve siempre con el dedo. Va a la altura del check, así no
 * cambia el alto de la fila.
 */
export function PriorityRow({
  task,
  now,
  onToggle,
  index,
  enter = true,
  optionsOpen,
  onOptions,
}: Props) {
  const done = task.status === "done";
  const meta = formatTaskMeta(task, now);
  const [entering] = useState(enter);
  return (
    <li
      className={cn(
        "group/row flex min-h-[44px] items-start gap-3 px-2 py-3.5",
        entering && "anim-stagger-up",
      )}
      style={{ "--stagger-index": Math.min(index, 5) } as CSSProperties}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: <input type="checkbox"> no acepta el relleno custom (anillo → punto) ni el spacing/transición del check. Conserva a11y vía role="checkbox" + aria-checked + aria-label + foco nativo del <button>. */}
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={
          done ? `Marcar "${task.title}" como pendiente` : `Marcar "${task.title}" como hecha`
        }
        onClick={() => onToggle(task)}
        className={cn(
          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]",
          done
            ? "border-[var(--color-ink)] bg-[var(--color-ink)]"
            : "border-[var(--color-border-strong)] bg-transparent hover:border-[var(--color-ink)]",
        )}
      >
        {done ? <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--color-bg)]" /> : null}
      </button>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          className={cn(
            "text-body",
            done ? "text-[var(--color-ink-soft)]" : "text-[var(--color-ink)]",
          )}
        >
          {task.title}
        </span>
        {meta ? (
          <span className="text-body-sm tabular-nums text-[var(--color-ink-soft)]">{meta}</span>
        ) : null}
      </span>
      <RowOptionsButton
        id={task.id}
        title={task.title}
        open={optionsOpen}
        onOpen={(byKeyboard) => onOptions(task, byKeyboard)}
        className="mt-0.5"
      />
    </li>
  );
}
