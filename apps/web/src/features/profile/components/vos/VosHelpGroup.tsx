"use client";

import { useState } from "react";
import { Button } from "@/components/kit/Button";
import { GuideSheet } from "@/features/guide/GuideSheet";
import { ContactMail, HelpSheet } from "@/features/guide/HelpSheet";
import { VosGroup, VosRow } from "./parts";

/** «Ayuda» de Vos: la guía, las preguntas frecuentes y a quién escribirle. */
export function VosHelpGroup() {
  const [open, setOpen] = useState<"guide" | "faq" | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <VosGroup title="Ayuda">
        <VosRow
          title="Cómo usar Ynara"
          sub="Lo que podés pedirme, con ejemplos."
          control={() => (
            <Button
              size="sm"
              aria-haspopup="dialog"
              aria-label="Ver cómo usar Ynara"
              onClick={() => setOpen("guide")}
            >
              Ver
            </Button>
          )}
        />
        <VosRow
          title="Preguntas y contacto"
          sub={
            <>
              Si no está la tuya, escribí a <ContactMail />.
            </>
          }
          control={() => (
            <Button
              size="sm"
              aria-haspopup="dialog"
              aria-label="Ver las preguntas frecuentes"
              onClick={() => setOpen("faq")}
            >
              Ver
            </Button>
          )}
        />
      </VosGroup>
      <GuideSheet open={open === "guide"} onClose={close} />
      <HelpSheet open={open === "faq"} onClose={close} />
    </>
  );
}
