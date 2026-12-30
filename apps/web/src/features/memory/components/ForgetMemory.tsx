"use client";

import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { useToast } from "@/components/kit/ToastStack";
import { useDeleteMemory } from "../api";
import type { MemNode } from "../net";

type Props = {
  node: MemNode;
  open: boolean;
  onClose: () => void;
  onForgotten: () => void;
};

/** Olvidar un recuerdo desde su fila, sin abrir la hoja. Con la misma confirmación. */
export function ForgetMemory({ node, open, onClose, onForgotten }: Props) {
  const toast = useToast();
  const remove = useDeleteMemory(node.layer, node.ref);

  async function forget() {
    try {
      await remove.mutateAsync();
    } catch {
      toast("No pude olvidarlo. Probá de nuevo.", { variant: "error" });
      return;
    }
    toast("Olvidado.");
    onForgotten();
  }

  return (
    <ConfirmModal
      open={open}
      onClose={onClose}
      title="¿Olvidar este recuerdo?"
      text="Se va para siempre y no lo vuelvo a tener en cuenta. No se puede deshacer."
      confirm="Olvidar"
      danger
      onConfirm={forget}
    />
  );
}
