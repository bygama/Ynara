"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Task, useDeleteTask } from "./api";

/**
 * Cuánto dura el «Deshacer» antes de que el borrado salga al servidor: lo
 * bastante para que un lector de pantalla diga el aviso y se llegue al botón.
 */
export const UNDO_WINDOW_MS = 8000;

/**
 * Borrar una prioridad con «Deshacer» en el aviso (skill ynara-interfaz §3:
 * cambio optimista, deshacer en el aviso). El backend no restaura una tarea
 * borrada, así que el `DELETE` espera `UNDO_WINDOW_MS`: mientras, `pending` es
 * la tarea del aviso y «Deshacer» la devuelve sin haber tocado nada. Vencido el
 * plazo, al borrar otra, si Hoy se desmonta o si la pestaña se oculta o se
 * cierra, el borrado sale (`useDeleteTask`, optimista). `hidden` son las que
 * la lista no muestra: la del plazo y las que están saliendo. Si una falla, vuelve y `failed` lo cuenta.
 */
export function useUndoableDelete() {
  const remove = useDeleteTask();
  const [pending, setPending] = useState<Task | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState(false);
  const timer = useRef<{ task: Task; id: number } | null>(null);
  // El desmontaje borra lo que quedó en plazo con el `mutateAsync` del último render.
  const mutateRef = useRef(remove.mutateAsync);
  mutateRef.current = remove.mutateAsync;

  const show = useCallback((id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  /** Saca al servidor el borrado en plazo, si hay uno. */
  const flush = useCallback(() => {
    const current = timer.current;
    if (!current) return;
    window.clearTimeout(current.id);
    timer.current = null;
    const { task } = current;
    // La promesa de cada borrado, no los callbacks de `mutate`: un `mutate`
    // nuevo desengancha los del anterior, y si ese falla en vuelo la tarea
    // quedaría oculta y sin aviso. Borrada, ya no está en el cache; si falló,
    // el cache la devolvió.
    mutateRef
      .current(task)
      .catch(() => setFailed(true))
      .finally(() => show(task.id));
  }, [show]);

  /** Vence el plazo: el borrado sale y el aviso se va. */
  const commit = useCallback(() => {
    flush();
    setPending(null);
  }, [flush]);

  const start = useCallback(
    (task: Task) => {
      flush();
      setFailed(false);
      setPending(task);
      setHidden((prev) => new Set(prev).add(task.id));
      const id = window.setTimeout(commit, UNDO_WINDOW_MS);
      timer.current = { task, id };
    },
    [flush, commit],
  );

  const undo = useCallback((): Task | null => {
    const current = timer.current;
    if (!current) return null;
    window.clearTimeout(current.id);
    timer.current = null;
    setPending(null);
    show(current.task.id);
    return current.task;
  }, [show]);

  const dismissFailed = useCallback(() => setFailed(false), []);

  // Salir de Hoy con el plazo abierto no deja el borrado a medias: sale igual.
  // Lo mismo al ocultar o cerrar la pestaña (`pagehide`, una recarga), donde
  // el desmontaje no llega; el `DELETE` va con `keepalive` y sobrevive.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") commit();
    };
    window.addEventListener("pagehide", commit);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", commit);
      document.removeEventListener("visibilitychange", onHidden);
      flush();
    };
  }, [flush, commit]);

  return { pending, hidden, start, undo, failed, dismissFailed };
}
