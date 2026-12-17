"use client";

import { useId, useRef } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { useAnimatedDialog } from "@/components/kit/useAnimatedDialog";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { GUIDE_COPY } from "./copy";
import { GuideSlides } from "./GuideSlides";

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * La guía de uso para quien ya pasó el onboarding (se abre desde Vos). La misma guía del
 * final del onboarding, sin «Saltar»: se cierra con su cruz, con Escape y con el fondo.
 * Cada vez que se abre arranca en la primera pantalla. En la compu, un diálogo ancho con
 * el texto y la miniatura lado a lado (la hoja de 440 px no le deja lugar a la
 * miniatura); en el celular, la hoja que sube.
 */
export function GuideSheet({ open, onClose }: Props) {
  const framed = useMediaQuery(BREAKPOINTS.framed);
  if (framed) return <GuideDialog open={open} onClose={onClose} />;
  return (
    <DragSheet open={open} onClose={onClose} title={GUIDE_COPY.title}>
      <GuideSlides variant="sheet" finishLabel="Listo" onFinish={onClose} />
    </DragSheet>
  );
}

/** El diálogo ancho (el modal del kit, más ancho): entra desde .96 y sale con la inversa. */
function GuideDialog({ open, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { rendered, leaving } = useAnimatedDialog(dialogRef, panelRef, open, { behind: true });
  return (
    // Escape cierra por `onCancel` y la cruz es la vía de teclado; el clic en el fondo es
    // un atajo de puntero.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape cierra vía onCancel; el clic en el fondo es un atajo de mouse.
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={cn("y-dialog y-modal y-guide-modal", leaving && "is-leaving")}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {rendered ? (
        <div ref={panelRef} className="y-sheet-in" inert={leaving}>
          <div className="y-sheet-body">
            {/* El nombre del diálogo; a la vista manda el título de cada pantalla. */}
            <h2 id={titleId} className="sr-only">
              {GUIDE_COPY.title}
            </h2>
            <button
              type="button"
              className="y-icon-btn y-guide-modal-close"
              aria-label="Cerrar"
              onClick={onClose}
            >
              <KitIcon name="cerrar" />
            </button>
            <GuideSlides variant="dialog" finishLabel="Listo" onFinish={onClose} />
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
