"use client";

import { useId, useRef } from "react";
import { cn } from "@/lib/cn";
import { useAnimatedDialog } from "./useAnimatedDialog";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  text: string;
  /** Rótulo del botón que confirma («Borrar», «Cerrar sesión»). */
  confirm: string;
  /** Rótulo del que vuelve atrás; por defecto «Cancelar» (en una baja se confundiría). */
  cancel?: string;
  /** Acción destructiva: el botón va en rojo. */
  danger?: boolean;
  onConfirm: () => void;
};

/**
 * Confirmación del diseño nuevo (demo `ui.js → confirmModal`): un `alertdialog`
 * centrado que entra con el resorte rápido. Confirmar corre `onConfirm` y cierra.
 */
export function ConfirmModal({
  open,
  onClose,
  title,
  text,
  confirm,
  cancel = "Cancelar",
  danger,
  onConfirm,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const { rendered, leaving } = useAnimatedDialog(dialogRef, panelRef, open);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-d`}
      className={cn("y-dialog y-modal", leaving && "is-leaving")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        // El navegador puede cerrarlo sin un `cancel` que se pueda frenar, igual que a
        // `DragSheet`: se avisa y se vuelve a mostrar, y el padre decide.
        const dialog = event.currentTarget;
        if (event.target !== dialog || !open || dialog.open) return;
        onClose();
        dialog.showModal();
      }}
    >
      {rendered ? (
        <div ref={panelRef} className="y-sheet-in" inert={leaving}>
          <div className="y-sheet-body">
            <h2 id={`${id}-t`} className="y-subtitle">
              {title}
            </h2>
            <p id={`${id}-d`} className="y-muted">
              {text}
            </p>
          </div>
          <div className="y-sheet-foot">
            <button type="button" className="y-btn y-btn-ghost" onClick={onClose}>
              {cancel}
            </button>
            <button
              type="button"
              className={cn("y-btn", danger ? "y-btn-danger" : "y-btn-primary")}
              onClick={() => {
                onConfirm();
                onClose();
              }}
            >
              {confirm}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
