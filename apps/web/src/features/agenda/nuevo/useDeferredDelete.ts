"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { TOAST_ACTION_LIFE_MS, type ToastHandle, useToast } from "@/components/kit/ToastStack";

type Pending<T> = { item: T; timer: number; toast: ToastHandle };

/**
 * Borrar con «Deshacer» como ventana antes del `DELETE` (plan del 12/12): el ítem
 * se oculta al instante, el aviso ofrece deshacer y, si nadie lo deshace, el borrado
 * sale al servidor cuando vence el aviso. El backend no restaura lo borrado, por eso
 * espera. Borrar otro, salir de la pantalla u ocultar la pestaña sacan el pendiente
 * al servidor; el aviso se cierra al salir, así «Deshacer» nunca queda tocable después
 * del `DELETE`. Si el borrado falla, el ítem vuelve y se avisa.
 */
export function useDeferredDelete<T extends { id: string }>(
  remove: (item: T) => Promise<unknown>,
  { done, failed }: { done: string; failed: string },
) {
  const toast = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef<Pending<T> | null>(null);
  const removeRef = useRef(remove);
  removeRef.current = remove;

  const show = useCallback((id: string) => {
    setHidden((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  /** Saca al servidor el borrado en ventana, si hay uno. */
  const flush = useCallback(() => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    window.clearTimeout(current.timer);
    current.toast.close();
    removeRef
      .current(current.item)
      .catch(() => toast(failed, { variant: "error" }))
      .finally(() => show(current.item.id));
  }, [failed, show, toast]);

  const undo = useCallback(
    (id: string) => {
      const current = pending.current;
      if (!current || current.item.id !== id) return;
      pending.current = null;
      window.clearTimeout(current.timer);
      show(id);
    },
    [show],
  );

  const start = useCallback(
    (item: T) => {
      flush();
      setHidden((prev) => new Set(prev).add(item.id));
      const handle = toast(done, { action: { label: "Deshacer", run: () => undo(item.id) } });
      // Ver PR del kit: onExpire. El aviso pausa su reloj con el puntero encima y este
      // timer no: el DELETE puede salir mientras la persona va a tocar «Deshacer» (y el
      // aviso se cierra). Cuando el kit tenga `onExpire`, el borrado sale de ahí.
      const timer = window.setTimeout(flush, TOAST_ACTION_LIFE_MS);
      pending.current = { item, timer, toast: handle };
    },
    [done, flush, toast, undo],
  );

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
      flush();
    };
  }, [flush]);

  return { hidden, start };
}
