"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

type Props = {
  /** Texto de la respuesta (lo que se copia). */
  text: string;
  /** El turno sigue llegando: la fila guarda su lugar pero no se ve. */
  streaming: boolean;
  /** La persona cortó la respuesta: se dice en la fila. */
  canceled: boolean;
  /** Es la última respuesta: sus botones se ven siempre; los de las viejas, al pasar o enfocar. */
  latest: boolean;
};

/** Cuánto dura «Copiado» (o «No se pudo copiar») en lugar de «Copiar». */
const COPIED_MS = 2000;

type Copy = "idle" | "copied" | "failed";

const COPY_LABEL: Record<Copy, string> = {
  idle: "Copiar",
  copied: "Copiado",
  failed: "No se pudo copiar",
};

/**
 * El pie de una respuesta: una fila callada. Hoy solo «Copiar» (leer en voz
 * alta llega cuando la voz pueda leer cualquier respuesta, no solo la del
 * turno hablado). Mientras el turno llega, la fila ya ocupa su alto, invisible
 * e inerte: al cerrar el stream no empuja nada. En las respuestas viejas los
 * botones no se dibujan en reposo (`opacity`, nunca `display: none`, así el
 * Tab los alcanza) y aparecen al pasar o enfocar el turno; sin hover, siempre.
 */
export function AnswerFooter({ text, streaming, canceled, latest }: Props) {
  const [copy, setCopy] = useState<Copy>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  return (
    <div
      aria-hidden={streaming || undefined}
      inert={streaming || undefined}
      className={cn(
        "-ml-2 mt-1 flex min-h-11 items-center gap-2 [@media(pointer:fine)]:min-h-8",
        streaming && "invisible",
      )}
    >
      <span
        className={cn(
          "inline-flex",
          !latest &&
            "opacity-0 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <button
          type="button"
          onClick={onCopy}
          className={cn(
            "inline-flex h-11 touch-manipulation items-center rounded-[var(--radius-pill)] px-2 text-body-sm transition-[color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:text-[var(--color-ink)] active:scale-[0.96] active:duration-[var(--duration-instant)] [@media(pointer:fine)]:h-8",
            copy === "failed" ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
          )}
        >
          {COPY_LABEL[copy]}
        </button>
      </span>
      {canceled ? (
        <p className="text-body-sm text-[var(--color-ink-soft)]">Respuesta cancelada</p>
      ) : null}
      {/* El nuevo nombre del botón no se anuncia solo: lo dice esta región
          (sin `role="status"`: el único status del hilo es el anuncio de la
          respuesta en MessageList). */}
      <span aria-live="polite" className="sr-only">
        {copy === "idle" ? "" : COPY_LABEL[copy]}
      </span>
    </div>
  );
}
