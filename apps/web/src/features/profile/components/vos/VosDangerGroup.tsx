"use client";

import { useState } from "react";
import { Button } from "@/components/kit/Button";
import { useToast } from "@/components/kit/ToastStack";
import { DeleteAccountDialog } from "../DeleteAccountDialog";
import { WipeMemoryDialog } from "../WipeMemoryDialog";
import { VosGroup, VosRow } from "./parts";

/**
 * Lo que borra, aparte y al final de Vos: la memoria y la cuenta. Las dos piden una
 * confirmación explícita en su diálogo (la de la memoria, con los conteos y la palabra; la
 * de la cuenta, con la contraseña o con Google).
 */
export function VosDangerGroup() {
  const toast = useToast();
  const [open, setOpen] = useState<"memory" | "account" | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <VosGroup title="Borrar tu memoria o tu cuenta">
        <VosRow
          title="Borrar tu memoria"
          sub="Se borra todo lo que recuerdo. No se puede deshacer."
          control={() => (
            <Button
              variant="danger"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => setOpen("memory")}
            >
              Borrar memoria
            </Button>
          )}
        />
        <VosRow
          title="Borrar tu cuenta"
          sub="Se borra todo: cuenta, memoria, charlas y agenda. No se puede deshacer."
          control={() => (
            <Button
              variant="danger"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => setOpen("account")}
            >
              Borrar cuenta
            </Button>
          )}
        />
      </VosGroup>
      <WipeMemoryDialog
        open={open === "memory"}
        onClose={close}
        onSuccess={() => toast("Memoria borrada.")}
      />
      <DeleteAccountDialog open={open === "account"} onClose={close} />
    </>
  );
}
