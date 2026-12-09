"use client";

import { useEffect, useRef, useState } from "react";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { TOAST_ACTION_ATTRIBUTE, Toast } from "@/components/ui/Toast";
import { OPTIONS_ATTRIBUTE } from "@/features/chat/components/RowOptionsButton";
import { type Task, useTasks, useToggleTask } from "../api";
import { useUndoableDelete } from "../useUndoableDelete";
import { HoyEmptyState } from "./HoyEmptyState";
import { PrioritiesSkeleton } from "./PrioritiesSkeleton";
import { PriorityRow } from "./PriorityRow";
import { TaskSheet } from "./TaskSheet";

/** El atributo del título de la sección: adonde va el foco si se va lo que lo tenía. */
const HEADING_ATTRIBUTE = "data-priorities-heading";

/**
 * Lleva el foco, en el próximo frame (después de que se cierre la hoja), al
 * primero de los selectores que encuentre. El último recurso es el título de
 * la página, así el foco nunca cae en `body`.
 */
function focusLater(...selectors: string[]): void {
  requestAnimationFrame(() => {
    for (const selector of [...selectors, "h1"]) {
      const target = document.querySelector<HTMLElement>(selector);
      if (target) {
        target.focus();
        return;
      }
    }
  });
}

/**
 * Sección **Prioridades del día** (wireframe 06 / build-plan E2). Conecta a
 * `GET /v1/tasks` (mock) vía `useTasks` y resuelve los 4 estados: cargando
 * (skeleton), error (con reintento), vacío y la lista con el check optimista
 * (`useToggleTask`).
 *
 * Borrar: el «⋯» de la fila abre su hoja (`TaskSheet`); «Borrar» la saca de la
 * lista al instante y el aviso trae «Deshacer» durante el plazo de
 * `useUndoableDelete`, que recién después pide el `DELETE`. Si falla, la tarea
 * vuelve y otro aviso lo dice. El foco va al «Deshacer» y, al deshacer, al
 * «⋯» de la tarea que volvió.
 *
 * Día despejado (sin prioridades) → composición completa de "Hoy vacío"
 * (`HoyEmptyState`, wireframe 07 / build-plan E5), sin el encabezado
 * "Prioridades" (no hay prioridades que titular).
 */
export function PrioritiesSection({ now }: { now: Date }) {
  const { data, isPending, isError, refetch, isFetching } = useTasks();
  const toggle = useToggleTask();
  const remove = useUndoableDelete();
  const [menu, setMenu] = useState<{ task: Task; instant: boolean } | null>(null);
  const tasks = data?.filter((task) => !remove.hidden.has(task.id));
  // Solo la primera carga entra escalonada; una fila que se monta después (la
  // que vuelve al deshacer, una tarea nueva) no se anima: agregar a una lista
  // no se anima. Cada fila decide al montarse (`enter`).
  const listShown = useRef(false);
  useEffect(() => {
    if (tasks) listShown.current = true;
  });

  // Vencido el plazo, el aviso se va: si tenía el foco, pasa al título. Al
  // deshacer no: el foco va al «⋯» de la tarea que volvió (`onUndo`).
  const hadPending = useRef(false);
  useEffect(() => {
    const had = hadPending.current;
    hadPending.current = remove.pending !== null;
    if (!had || remove.pending !== null) return;
    if (document.activeElement?.hasAttribute(TOAST_ACTION_ATTRIBUTE)) {
      focusLater(`[${HEADING_ATTRIBUTE}]`);
    }
  }, [remove.pending]);

  const onDelete = (task: Task) => {
    setMenu(null);
    remove.start(task);
    focusLater(`[${TOAST_ACTION_ATTRIBUTE}]`);
  };

  const onUndo = () => {
    const task = remove.undo();
    if (!task) return;
    // El aviso no venció: lo deshicieron. El efecto de arriba no manda el foco
    // al título, que ganaría por llegar un frame después.
    hadPending.current = false;
    focusLater(`[${OPTIONS_ATTRIBUTE}="${task.id}"]`);
  };

  // Mientras el aviso sale, `pending` ya es null: conserva el título para que no se vacíe a mitad de la animación.
  const lastTitle = useRef("");
  if (remove.pending) lastTitle.current = remove.pending.title;
  const deletedTitle = remove.pending?.title ?? lastTitle.current;

  const overlays = (
    <>
      <TaskSheet
        task={menu?.task ?? null}
        instant={menu?.instant ?? false}
        onClose={() => setMenu(null)}
        onDelete={onDelete}
      />
      <Toast
        message={
          <>
            Borraste «
            {/* Una línea: el título se recorta con «…», pero el texto entero está en el DOM. */}
            <span className="inline-block max-w-[min(16rem,calc(100vw_-_14rem))] truncate align-bottom">
              {deletedTitle}
            </span>
            ».
          </>
        }
        visible={remove.pending !== null}
        // El plazo lo lleva `useUndoableDelete`: el aviso no se va solo.
        duration={0}
        onDismiss={() => {}}
        action={{ label: "Deshacer", onClick: onUndo }}
      />
      <Toast
        message="No se pudo borrar la tarea."
        // Un aviso a la vez: el del error espera a que se vaya el de «Deshacer».
        visible={remove.failed && remove.pending === null}
        variant="error"
        onDismiss={remove.dismissFailed}
      />
    </>
  );

  // Los avisos y la hoja van en el mismo lugar con y sin tareas: si cambiaran
  // de lugar, se remontarían cuando la lista se vacía o vuelve, y el aviso se
  // iría de golpe, sin su salida y con el foco adentro.
  const content =
    !isPending && !isError && tasks?.length === 0 ? (
      <HoyEmptyState />
    ) : (
      <section className="flex flex-col gap-3" aria-busy={isPending}>
        <h2
          tabIndex={-1}
          {...{ [HEADING_ATTRIBUTE]: "" }}
          className="text-caption text-[var(--color-ink-soft)] focus:outline-none"
        >
          Prioridades del día
        </h2>

        {isPending ? (
          <PrioritiesSkeleton />
        ) : isError ? (
          <EmptyStateCard
            title="No pudimos traer tus prioridades"
            hint="Puede ser un problema de conexión. Probá de nuevo."
            action={
              <button
                type="button"
                onClick={() => refetch()}
                disabled={isFetching}
                className="text-button text-[var(--color-ink)] underline underline-offset-4 disabled:opacity-50"
              >
                Reintentar
              </button>
            }
          />
        ) : (
          <ul className="flex flex-col divide-y divide-[var(--color-border)]">
            {tasks?.map((task, index) => (
              <PriorityRow
                key={task.id}
                task={task}
                now={now}
                index={index}
                enter={!listShown.current}
                onToggle={toggle.mutate}
                optionsOpen={menu?.task.id === task.id}
                onOptions={(t, byKeyboard) => setMenu({ task: t, instant: byKeyboard })}
              />
            ))}
          </ul>
        )}
      </section>
    );

  return (
    <>
      {content}
      {overlays}
    </>
  );
}
