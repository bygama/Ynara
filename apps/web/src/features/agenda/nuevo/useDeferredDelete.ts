"use client";

import { EVENT_READ_ONLY_COPY, isEventReadOnlyError } from "@ynara/core/features/integrations";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ToastHandle, useToast } from "@/components/kit/ToastStack";

type Pending<T> = { item: T; toast: ToastHandle };

/**
 * Borrar con «Deshacer» como ventana antes del `DELETE` (plan del 12/12): el ítem
 * se oculta al instante, el aviso ofrece deshacer y, si nadie lo deshace, el borrado
 * sale al servidor cuando el aviso vence (`onExpire` del kit: respeta la pausa con el
 * puntero encima y también corre si un aviso nuevo lo saca de la pila). El backend no
 * restaura lo borrado, por eso espera.
 *
 * `onExpire` no corre al desmontarse el proveedor de avisos ni con la pestaña ida: por
 * eso borrar otro, salir de la pantalla u ocultar o cerrar la pestaña también sacan el
 * pendiente al servidor (y cierran el aviso, así «Deshacer» nunca queda tocable después
 * del `DELETE`). Si el borrado falla, el ítem vuelve y se avisa.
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

  /** Saca al servidor el borrado en ventana (solo el de `id`, si se pasa). */
  const flush = useCallback(
    (id?: string) => {
      const current = pending.current;
      if (!current || (id !== undefined && current.item.id !== id)) return;
      pending.current = null;
      current.toast.close();
      removeRef
        .current(current.item)
        .catch((error: unknown) =>
          // Un evento importado de Google es de solo lectura (ADR-041 D4): el 409 se explica.
          toast(isEventReadOnlyError(error) ? EVENT_READ_ONLY_COPY : failed, { variant: "error" }),
        )
        .finally(() => show(current.item.id));
    },
    [failed, show, toast],
  );

  const undo = useCallback(
    (id: string) => {
      const current = pending.current;
      if (!current || current.item.id !== id) return;
      pending.current = null;
      show(id);
    },
    [show],
  );

  const start = useCallback(
    (item: T) => {
      flush();
      // Sin `ToastProvider` no hay aviso ni `onExpire`: el borrado saldría recién al
      // salir de la pantalla o al ocultar la pestaña. `useToast` no dice si hay
      // proveedor, así que se mira si su contenedor está en la página. Solo en
      // desarrollo y sin datos del ítem.
      if (process.env.NODE_ENV !== "production" && !document.querySelector(".y-toasts")) {
        console.warn(
          "useDeferredDelete: no hay ToastProvider; el borrado sale recién al salir de la pantalla o al ocultar la pestaña.",
        );
      }
      setHidden((prev) => new Set(prev).add(item.id));
      const handle = toast(done, {
        action: { label: "Deshacer", run: () => undo(item.id) },
        onExpire: () => flush(item.id),
      });
      pending.current = { item, toast: handle };
    },
    [done, flush, toast, undo],
  );

  useEffect(() => {
    const onPageHide = () => flush();
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onHidden);
      flush();
    };
  }, [flush]);

  return { hidden, start };
}
