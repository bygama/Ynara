"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/kit/Button";
import { YnaraMarkThemed } from "@/components/ui/YnaraMarkThemed";
import { FEATURES } from "@/lib/features";
import { useA11yStore } from "@/stores/a11y";

type Props = {
  /** Se llama una vez transcurrida la animación (o inmediatamente si motion=reduce). */
  onComplete: () => void;
  /** La frase que dice qué se anotó recién, en vez de la de siempre. */
  noted?: string | null;
};

const HOLD_MS = 1500;
/** Con lo que se anotó, más: hay que alcanzar a leerlo. El botón deja seguir antes. */
const HOLD_NOTED_MS = 8000;

/**
 * Pantalla outro mostrada después de cerrar el onboarding.
 *
 * - Mark Ynara grande, centrado, con `anim-pulse-soft` (keyframe en
 *   `motion.css`) durante 1.5s, o más si dice qué se anotó recién.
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
    const timer = window.setTimeout(onComplete, noted ? HOLD_NOTED_MS : HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [onComplete, noted]);

  // El botón que se tocó se fue con el paso: el foco pasa a este, y con él se lee la frase.
  const goOn = useRef<HTMLButtonElement>(null);
  const messageId = useId();
  useEffect(() => goOn.current?.focus(), []);

  // Diseño nuevo: la misma frase en la tarjeta del póster.
  if (FEATURES.newDesign) {
    return (
      <div className="y-poster-card y-onb-card y-onb-outro y-rise">
        <YnaraMarkThemed size={72} className={reduceMotion ? undefined : "anim-pulse-soft"} />
        <div role="status" id={messageId} className="y-head">
          <p className="y-title">Listo, te estoy esperando.</p>
          <p className="y-muted">{noted ?? "Tu perfil queda guardado. Volvé cuando quieras."}</p>
        </div>
        {noted ? (
          <Button ref={goOn} variant="primary" aria-describedby={messageId} onClick={onComplete}>
            Ir a Hoy
          </Button>
        ) : null}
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
