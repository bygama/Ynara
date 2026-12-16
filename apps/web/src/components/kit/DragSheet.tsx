"use client";

import { type PointerEvent, type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "@/lib/cn";
import { KitIcon } from "./KitIcon";
import { useAnimatedDialog } from "./useAnimatedDialog";

type Props = {
  open: boolean;
  /** Pedido de cierre (Escape, fondo, «Cerrar», arrastre): el padre pone `open` en false. */
  onClose: () => void;
  title: string;
  /**
   * Dato chico debajo del título (va como bajada, no como rótulo arriba). Puede
   * llevar una marca junto al texto (el diamante de un recuerdo).
   */
  eyebrow?: ReactNode;
  children: ReactNode;
  /** Acciones al pie (botones). */
  footer?: ReactNode;
  className?: string;
};

/** Hasta dónde una hoja sube desde abajo (y se arrastra): DESIGN.md, hojas en angosto. */
const NARROW = "(max-width: 40rem)";

/** Elementos desde donde no se arrastra (se usan para otra cosa). */
const NO_DRAG = "button, a, input, select, textarea, [contenteditable]";

/**
 * Hoja del diseño nuevo (demo `ui.js → sheet`). En escritorio entra por la
 * derecha; hasta 640 px sube desde abajo, con asa, y se cierra arrastrándola
 * hacia abajo desde la cabecera o el asa (con resistencia elástica hacia arriba).
 * Entra con el resorte suave y sale con la inversa, más rápida; mientras está
 * abierta, el panel de atrás se achica apenas. Escape y el fondo también cierran.
 *
 * Los avisos (`useToast`) que se disparan con la hoja abierta aparecen adentro
 * de ella (la capa superior), no detrás.
 */
export function DragSheet({ open, onClose, title, eyebrow, children, footer, className }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { rendered, leaving } = useAnimatedDialog(dialogRef, panelRef, open, { behind: true });
  // Cada apertura arranca sin el arrastre de la vez anterior (el velo pleno).
  useEffect(() => {
    if (open) dialogRef.current?.style.removeProperty("--drag");
  }, [open]);
  const drag = useRef<{ id: number; y0: number; dy: number; h: number; last: [number, number][] }>(
    null,
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (drag.current || event.button !== 0 || !window.matchMedia?.(NARROW).matches) return;
    if (!target.closest(".y-sheet-grip, .y-sheet-head") || target.closest(NO_DRAG)) return;
    const panel = event.currentTarget;
    drag.current = {
      id: event.pointerId,
      y0: event.clientY,
      dy: 0,
      h: panel.offsetHeight || 1,
      last: [[performance.now(), 0]],
    };
    try {
      panel.setPointerCapture(event.pointerId);
    } catch {
      // Puntero sintético: el arrastre sigue igual sin captura.
    }
    panel.classList.add("is-dragging");
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    const raw = event.clientY - d.y0;
    // Hacia abajo sigue al dedo; hacia arriba, resistencia elástica.
    d.dy = raw >= 0 ? raw : -18 * Math.log1p(-raw / 18);
    event.currentTarget.style.translate = `0 ${d.dy.toFixed(1)}px`;
    dialogRef.current?.style.setProperty("--drag", Math.max(0, Math.min(1, d.dy / d.h)).toFixed(3));
    d.last.push([performance.now(), d.dy]);
    if (d.last.length > 5) d.last.shift();
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    drag.current = null;
    const panel = event.currentTarget;
    panel.classList.remove("is-dragging");
    const [t0, d0] = d.last[0] ?? [0, 0];
    const [t1, d1] = d.last[d.last.length - 1] ?? [0, 0];
    const velocity = (d1 - d0) / Math.max(1, t1 - t0);
    if (d.dy > d.h * 0.3 || (velocity > 0.5 && d.dy > 24)) {
      onClose();
      return;
    }
    panel.style.translate = "";
    dialogRef.current?.style.removeProperty("--drag");
  };

  return (
    // Escape cierra por `onCancel` y el botón «Cerrar» es la vía de teclado; el
    // clic en el fondo es un atajo de puntero, no la única salida.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape cierra vía onCancel; el clic en el fondo es un atajo de mouse.
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={cn("y-dialog y-sheet", leaving && "is-leaving")}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {rendered ? (
        <div
          ref={panelRef}
          className={cn("y-sheet-in", className)}
          inert={leaving}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <i className="y-sheet-grip" aria-hidden />
          <div className="y-sheet-head">
            <div>
              <h2 id={titleId} className="y-subtitle">
                {title}
              </h2>
              {eyebrow ? <p className="y-note">{eyebrow}</p> : null}
            </div>
            <button type="button" className="y-icon-btn" aria-label="Cerrar" onClick={onClose}>
              <KitIcon name="cerrar" />
            </button>
          </div>
          <div className="y-sheet-body">{children}</div>
          {footer ? <div className="y-sheet-foot">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}
