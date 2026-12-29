"use client";

import { useEffect } from "react";
import { YnaraMarkThemed } from "@/components/ui/YnaraMarkThemed";
import { FEATURES } from "@/lib/features";
import { useA11yStore } from "@/stores/a11y";

type Props = {
  /** Se llama una vez transcurrida la animación (o inmediatamente si motion=reduce). */
  onComplete: () => void;
  /** Lo que se anotó recién, para confirmarlo en vez de la frase de siempre. */
  noted?: string | null;
};

const HOLD_MS = 1500;

/**
 * Pantalla outro mostrada después de cerrar el onboarding.
 *
 * - Mark Ynara grande, centrado, con `anim-pulse-soft` (keyframe en
 *   `motion.css`) durante 1.5s.
 * - Si el usuario pidió `motion=reduce` (o el OS lo pide y no hay override),
 *   se omite la animación y el mark se muestra estático.
 * - El parent maneja el unmount via `onComplete` (típicamente navegando
 *   a `/hoy?welcome=true`, la tab Hoy del app shell).
 */
export function CelebrationOutro({ onComplete, noted }: Props) {
  const motion = useA11yStore((s) => s.motion);

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const reduceMotion = motion === "reduce" || (motion === "auto" && prefersReducedMotion);

  useEffect(() => {
    const timer = window.setTimeout(onComplete, HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  // Diseño nuevo: la misma frase en la tarjeta del póster.
  if (FEATURES.newDesign) {
    return (
      <div className="y-poster-card y-onb-card y-onb-outro y-rise">
        <YnaraMarkThemed size={72} className={reduceMotion ? undefined : "anim-pulse-soft"} />
        <p className="y-title">Listo, te estoy esperando.</p>
        <p className="y-muted">
          {noted ? `«${noted}» ya está en Hoy.` : "Tu perfil queda guardado. Volvé cuando quieras."}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[80vh] w-full max-w-[480px] flex-1 flex-col items-center justify-center gap-10 px-6 py-12 text-center">
      <YnaraMarkThemed size={112} className={reduceMotion ? undefined : "anim-pulse-soft"} />
      <div className="flex flex-col items-center gap-2">
        <p className="text-display text-[var(--color-ink-deep)]">Listo, te estoy esperando.</p>
        <p className="text-body text-[var(--color-ink-soft)]">
          Tu perfil queda guardado. Volvé cuando quieras.
        </p>
      </div>
    </div>
  );
}
