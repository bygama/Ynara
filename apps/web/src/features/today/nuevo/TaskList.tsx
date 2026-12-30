"use client";

import { useReorderTasks } from "@ynara/core/features/today";
import type { Task } from "@ynara/shared-schemas";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnimatedList } from "@/components/kit/AnimatedList";
import { KitIcon } from "@/components/kit/KitIcon";
import { ActionMenu, type MenuEntry } from "@/components/kit/Menu";
import { motion } from "@/components/kit/micro";
import { Row } from "@/components/kit/Row";
import { SwipeRow } from "@/components/kit/SwipeRow";
import { useToast } from "@/components/kit/ToastStack";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { type HoyTask, inOrder } from "./tasks";

/** El tope del backend para un orden a mano. */
const MAX_REORDER = 200;

type Props = {
  "aria-labelledby": string;
  /** Todos los de hoy, en su orden; los hechos, al final. */
  list: readonly HoyTask[];
  /** Cuántos se ven. */
  limit: number;
  /** Los pendientes de otros días: el orden a mano se guarda con todos. */
  later: readonly Task[];
  /** `check`: el tilde de la fila, para el destello. */
  onToggle: (task: Task, check: Element | null) => void;
  onOpen: (task: Task) => void;
  onDelete: (task: Task) => void;
};

type Drag = {
  id: string;
  pointer: number;
  row: HTMLElement;
  startY: number;
  startTop: number;
  y: number;
  /** El orden al empezar. */
  from: readonly string[];
};

/**
 * Los pendientes de hoy. Se tildan tocando la fila (o deslizándola con el dedo) y se
 * ordenan arrastrando el tirador, con las flechas sobre él o desde el menú de la fila.
 */
export function TaskList({ list, limit, later, onToggle, onOpen, onDelete, ...ids }: Props) {
  const reduced = useReducedMotion();
  const toast = useToast();
  const reorder = useReorderTasks();
  const box = useRef<HTMLDivElement>(null);
  /** El orden elegido, hasta que lo tenga la lista guardada. */
  const [order, setOrder] = useState<readonly string[] | null>(null);
  const [said, setSaid] = useState("");
  const items = useMemo(
    () => (order ? inOrder(list, order) : list).slice(0, limit),
    [list, order, limit],
  );
  const pending = (order ? inOrder(list, order) : list)
    .filter((h) => h.task.status === "pending")
    .map((h) => h.task.id);
  /** Los que se pueden mover: los pendientes que están a la vista. */
  const movable = Math.min(pending.length, limit);

  // Un guardado por vez: el último orden es el que queda.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** El orden que se está guardando, si hay uno. */
  const unsaved = useRef<readonly string[] | null>(null);
  const save = (next: readonly string[]) => {
    const all = [...next, ...later.map((t) => t.id)].slice(0, MAX_REORDER);
    unsaved.current = next;
    queue.current = queue.current
      .then(() => reorder.mutateAsync(all))
      .catch(() => toast("No pude guardar el orden. Volvió como estaba.", { variant: "error" }))
      .then(() => {
        if (unsaved.current === next) unsaved.current = null;
        setOrder((current) => (current === next ? null : current));
      });
  };
  const moved = (id: string, by: -1 | 1): readonly string[] | null => {
    const at = pending.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= movable) return null;
    const next = [...pending];
    next.splice(at, 1);
    next.splice(to, 0, id);
    return next;
  };
  const say = (task: Task, next: readonly string[]) =>
    setSaid(`«${task.title}», lugar ${next.indexOf(task.id) + 1} de ${next.length}.`);
  const refocus = useRef<string | null>(null);
  const step = (task: Task, by: -1 | 1) => {
    const next = moved(task.id, by);
    if (!next) return;
    setOrder(next);
    say(task, next);
    save(next);
  };

  // ── Arrastrar ──
  const drag = useRef<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  /** La fila sigue al puntero desde donde está ahora, aunque ya haya cambiado de lugar. */
  const follow = (d: Drag) => {
    const dy = d.y - d.startY - (d.row.offsetTop - d.startTop);
    d.row.style.translate = `0 ${dy}px`;
    return dy;
  };
  const onMove = (event: globalThis.PointerEvent) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    d.y = event.clientY;
    const dy = follow(d);
    const beside = (
      dy > 0 ? d.row.nextElementSibling : d.row.previousElementSibling
    ) as HTMLElement | null;
    if (!beside || Math.abs(dy) <= beside.offsetHeight / 2) return;
    const next = moved(d.id, dy > 0 ? 1 : -1);
    if (next) setOrder(next);
  };
  const onEnd = (event: globalThis.PointerEvent) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    stop.current?.();
    const from = d.row.style.translate;
    d.row.style.translate = "";
    if (!reduced && typeof d.row.animate === "function") {
      d.row.animate([{ translate: from }, { translate: "0 0" }], motion("snappy"));
    }
    // Sin cambio, manda de nuevo la lista (o el orden que todavía se está guardando).
    if (event.type === "pointercancel" || pending.join() === d.from.join()) {
      setOrder(unsaved.current);
      return;
    }
    const task = list.find((h) => h.task.id === d.id)?.task;
    if (task) say(task, pending);
    setOrder(pending);
    save(pending);
  };
  // Los del último dibujo: el arrastre vive en la ventana, porque al cambiar de lugar la
  // fila se mueve en el documento y perdería el puntero.
  const handlers = useRef({ onMove, onEnd });
  handlers.current = { onMove, onEnd };
  useEffect(() => () => stop.current?.(), []);

  const grab = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    // Ni el deslizar ni el menú de la fila arrancan desde el tirador.
    event.stopPropagation();
    const row = event.currentTarget.closest<HTMLElement>("li");
    if (event.button !== 0 || !event.isPrimary || !row || drag.current) return;
    drag.current = {
      id,
      pointer: event.pointerId,
      row,
      startY: event.clientY,
      startTop: row.offsetTop,
      y: event.clientY,
      from: pending,
    };
    row.classList.add("is-held");
    const move = (e: globalThis.PointerEvent) => handlers.current.onMove(e);
    const end = (e: globalThis.PointerEvent) => handlers.current.onEnd(e);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    stop.current = () => {
      drag.current = null;
      stop.current = null;
      row.classList.remove("is-held");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  };

  const shown = items.map((h) => h.task.id).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: corre cuando cambia el orden a la vista.
  useLayoutEffect(() => {
    const d = drag.current;
    if (d) {
      // La lista anima a las que se corren; la que está en la mano sigue al puntero.
      for (const a of d.row.getAnimations?.() ?? []) a.cancel();
      follow(d);
    }
    // Al moverse en el documento, el tirador pierde el foco.
    if (refocus.current) {
      box.current
        ?.querySelector<HTMLElement>(`[data-task="${refocus.current}"] .y-hoy-grip`)
        ?.focus({ preventScroll: true });
      refocus.current = null;
    }
  }, [shown]);

  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>, task: Task) => {
    const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
    if (!by) return;
    event.preventDefault();
    if (moved(task.id, by)) refocus.current = task.id;
    step(task, by);
  };
  const toggle = (task: Task) =>
    onToggle(task, box.current?.querySelector(`[data-task="${task.id}"] .y-check`) ?? null);

  const actions = (task: Task): MenuEntry[] => {
    const done = task.status === "done";
    return [
      {
        label: done ? "Reabrir" : "Hecho",
        icon: done ? "deshacer" : "check",
        onSelect: () => toggle(task),
      },
      { label: "Editar", icon: "editar", onSelect: () => onOpen(task) },
      ...(done || movable < 2
        ? []
        : ([
            {
              label: "Subir",
              disabled: moved(task.id, -1) === null,
              onSelect: () => step(task, -1),
            },
            { label: "Bajar", disabled: moved(task.id, 1) === null, onSelect: () => step(task, 1) },
          ] satisfies MenuEntry[])),
      "separator",
      { label: "Borrar", icon: "borrar", danger: true, onSelect: () => onDelete(task) },
    ];
  };

  return (
    <div ref={box}>
      <AnimatedList {...ids} items={items} itemKey={(h) => h.task.id} className="y-hoy-tasks">
        {({ task, meta, important }) => {
          const done = task.status === "done";
          return (
            <div data-task={task.id}>
              <ActionMenu label={`Acciones de ${task.title}`} items={actions(task)}>
                <SwipeRow
                  right={{
                    label: done ? "Reabrir" : "Hecho",
                    icon: done ? "deshacer" : "check",
                    run: () => toggle(task),
                  }}
                >
                  <Row
                    className={cn("y-hoy-task", done && "is-done")}
                    title={task.title}
                    sub={meta}
                    wrap
                    checked={done}
                    onClick={() => toggle(task)}
                    trailing={
                      task.mode ? (
                        <i
                          className={important ? "y-dot" : "y-dot is-hollow"}
                          style={{ "--c": `var(--m-${task.mode})` } as CSSProperties}
                          aria-hidden
                        />
                      ) : null
                    }
                    actions={
                      <>
                        <button
                          type="button"
                          className="y-icon-btn y-hoy-task-act"
                          aria-label={`Editar «${task.title}»`}
                          onClick={() => onOpen(task)}
                        >
                          <KitIcon name="editar" size={18} />
                        </button>
                        {done || movable < 2 ? null : (
                          <button
                            type="button"
                            className="y-icon-btn y-hoy-task-act y-hoy-grip"
                            aria-label={`Mover «${task.title}» con las flechas`}
                            aria-keyshortcuts="ArrowUp ArrowDown"
                            onPointerDown={(e) => grab(e, task.id)}
                            onKeyDown={(e) => onGripKey(e, task)}
                          >
                            <i aria-hidden />
                          </button>
                        )}
                      </>
                    }
                  />
                </SwipeRow>
              </ActionMenu>
            </div>
          );
        }}
      </AnimatedList>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}
