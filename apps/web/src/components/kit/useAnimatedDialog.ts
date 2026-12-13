"use client";

import { type RefObject, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";

/** Tope de la salida: si `animationend` no llega (pestaña oculta), se cierra igual. */
const EXIT_FALLBACK_MS = 420;

/** Cuántas hojas abiertas achican lo de atrás (`html.y-behind`). */
let behindCount = 0;
function setBehind(delta: 1 | -1): void {
  behindCount = Math.max(0, behindCount + delta);
  document.documentElement.classList.toggle("y-behind", behindCount > 0);
}

/**
 * Lo común de las hojas y los modales del diseño nuevo, sobre `<dialog>` nativo
 * (foco atrapado, Escape y devolución del foco gratis). El padre controla `open`;
 * al pasar a `false`, el diálogo sale con su animación (`.is-leaving`) y recién
 * después se cierra. Con menos movimiento cierra al instante.
 *
 * Devuelve `rendered` (si el contenido va montado) y `leaving`. Mientras sale no
 * recibe clics (kit.css), así no hay un «Guardar» doble.
 */
export function useAnimatedDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
  { behind = false }: { behind?: boolean } = {},
): { rendered: boolean; leaving: boolean } {
  const reduced = useReducedMotion();
  const [leaving, setLeaving] = useState(false);
  const heldRef = useRef(false);

  // El `<dialog>` es un sistema imperativo (showModal/close): se sincroniza con la prop.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setLeaving(false);
      if (!dialog.open) dialog.showModal();
      if (behind && !heldRef.current) {
        heldRef.current = true;
        setBehind(1);
      }
      return;
    }
    if (heldRef.current) {
      heldRef.current = false;
      setBehind(-1);
    }
    if (!dialog.open) return;
    if (reduced) {
      dialog.close();
      return;
    }
    setLeaving(true);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      setLeaving(false);
    };
    const panel = panelRef.current;
    const onEnd = (event: AnimationEvent) => {
      if (event.target === panel) finish();
    };
    panel?.addEventListener("animationend", onEnd);
    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS);
    return () => {
      panel?.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
    };
  }, [open, reduced, behind, dialogRef, panelRef]);

  // Al desmontar: nada abierto huérfano ni lo de atrás achicado.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (heldRef.current) {
        heldRef.current = false;
        setBehind(-1);
      }
      if (dialog?.open) dialog.close();
    };
  }, [dialogRef]);

  return { rendered: open || leaving, leaving };
}
