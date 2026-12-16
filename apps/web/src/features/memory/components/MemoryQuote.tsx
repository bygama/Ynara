"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { isLongQuote } from "../present";

/**
 * La cita del recuerdo elegido. Una frase va como título; un resumen largo, en la
 * letra de lectura (`isLongQuote`). Hasta seis renglones; si no entra, «Leer más» la
 * abre entera (y en el marco se recorre adentro de la tarjeta, que no crece sobre
 * el rincón). El padre le pone `key` por recuerdo: al cambiar de recuerdo vuelve
 * cerrada y se mide de nuevo.
 */
export function MemoryQuote({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);

  useLayoutEffect(() => {
    const quote = ref.current;
    if (!quote || open) return;
    const measure = () => setClamped(quote.scrollHeight > quote.clientHeight + 1);
    measure();
    // Al cargar la letra o cambiar el ancho, el corte cae en otro renglón.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(quote);
    return () => ro?.disconnect();
  }, [open]);

  return (
    <>
      <p
        ref={ref}
        id={id}
        className={cn("y-mem-quote", isLongQuote(text) && "is-long", open && "is-open")}
      >
        «{text}»
      </p>
      {clamped || open ? (
        <button
          type="button"
          className="y-link-btn y-mem-more"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Leer menos" : "Leer más"}
        </button>
      ) : null}
    </>
  );
}
