import { cn } from "@/lib/cn";

/**
 * Texturas de la guía «Universo de marca» (`public/textures/`). Cada una es una
 * capa absoluta y decorativa que cubre a su contenedor: el contenedor va con
 * `position: relative` (o `isolate`) y el contenido encima, con `z-index`.
 * Todo responde al tema y al modo por CSS (kit.css), sin JS.
 */

export type WavesTone = "auto" | "claro" | "noche" | "luz";

/**
 * Ondas del territorio. `auto` sigue al tema (claras en Marfil, nocturnas en
 * Noche); `luz` son blancas y suaves, para ir sobre la superficie de marca.
 */
export function Waves({
  tone = "auto",
  side = "end",
  className,
}: {
  tone?: WavesTone;
  /** Solo con `luz`: de qué lado van (el opuesto al texto). */
  side?: "start" | "end";
  className?: string;
}) {
  return (
    <i
      aria-hidden
      className={cn(
        "y-waves",
        `is-${tone}`,
        tone === "luz" && side === "start" && "is-start",
        className,
      )}
    />
  );
}

/** Trama «Continuidad»: líneas de flujo paralelas, en `currentColor`. */
export function Trama({ className }: { className?: string }) {
  return <i aria-hidden className={cn("y-trama", className)} />;
}

/** Textura «Campo de nodos», en `currentColor`. */
export function NodeField({ className }: { className?: string }) {
  return <i aria-hidden className={cn("y-node-field", className)} />;
}

export type RedDensity = "dispersa" | "media" | "densa";

/** Patrón «Red de memoria»: azul y violeta en Marfil, claro en Noche. */
export function RedPattern({
  density = "media",
  className,
}: {
  density?: RedDensity;
  className?: string;
}) {
  return <i aria-hidden className={cn("y-red", `is-${density}`, className)} />;
}
