"use client";

import { useEffect, useState } from "react";

/** Cuánto dura «Copiado» (o «No se pudo copiar») en lugar de «Copiar». */
const COPIED_MS = 2000;

export type CopyState = "idle" | "copied" | "failed";

export const COPY_LABEL: Record<CopyState, string> = {
  idle: "Copiar",
  copied: "Copiado",
  failed: "No se pudo copiar",
};

/**
 * Copiar un texto y decir cómo salió: «Copiado» o «No se pudo copiar» durante
 * dos segundos, después vuelve a «Copiar». Lo usan el pie de la respuesta y
 * las acciones de la pregunta. `text` puede ser una función: se arma al copiar.
 */
export function useCopy(text: string | (() => string)): {
  copy: CopyState;
  onCopy: () => Promise<void>;
} {
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : text());
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  return { copy, onCopy };
}
