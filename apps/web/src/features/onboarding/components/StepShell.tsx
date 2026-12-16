"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";

type Props = {
  title: string;
  subtitle?: string;
  /**
   * Nota corta bajo el subtítulo, todavía dentro del encabezado (hoy, el aviso de
   * privacidad del alta). Va en letra chica: acompaña, no compite con el subtítulo.
   */
  note?: ReactNode;
  children: ReactNode;
  /** Slot opcional al pie (StepFooter). */
  footer?: ReactNode;
  /**
   * Lo que va después de la acción principal: la alternativa (Google), el aviso de
   * privacidad y el cambio entre crear cuenta e iniciar sesión. En el diseño nuevo va
   * debajo del pie, así la acción queda pegada a los campos; en el de siempre, antes.
   */
  after?: ReactNode;
  /**
   * Step "hero" (primera impresión): el title usa `text-display` (poster
   * editorial 42→56px) en vez de `text-title`. Reservado para el step `auth`
   * — DESIGN.md §4 / comentario de `.text-display` en globals.
   */
  hero?: boolean;
  /** Id del subtítulo, para que un campo lo referencie con `aria-describedby`. */
  subtitleId?: string;
  className?: string;
};

/**
 * Container del contenido de un step. Aplica:
 *  - Mobile: max-width 480, padding cómodo (px-6 py-8).
 *  - Desktop (≥640): max-width 560, padding extra (px-10 py-14) y más
 *    aire vertical entre header / body. NO usamos card blanca en
 *    desktop — el lenguaje del onboarding es "papel sobre canvas
 *    ivory + LivingField"; un card-in-card mata la respiración.
 *  - Header con jerarquía clara: title (ink-deep) → subtitle (ink-soft). Sin
 *    rótulo chico arriba del título: el paso ya lo marcan los puntos del
 *    header (DESIGN.md §3).
 *  - Animación de entrada `anim-fade-up` (respeta prefers-reduced-motion
 *    + override del a11y store).
 */
export function StepShell({
  title,
  subtitle,
  note,
  children,
  footer,
  after,
  hero = false,
  subtitleId,
  className,
}: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Al montar un step nuevo, llevar el foco a su título (tabIndex -1) para que
  // teclado y lector de pantalla no queden en el <body> tras navegar — y el SR
  // anuncie el título del paso. Si un input con autoFocus (auth/nombre) ya tomó
  // el foco, no se lo robamos.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) {
      headingRef.current?.focus();
    }
  }, []);

  // Diseño nuevo: la tarjeta del póster. Mismo título (con el foco), misma
  // bajada y los mismos hijos; en el primer paso, el titular de la guía arriba.
  if (FEATURES.newDesign) {
    return (
      <div className={cn("y-poster-card y-onb-card y-rise", className)}>
        {hero ? (
          <p className="y-title y-onb-tagline">
            <span className="y-onb-light">
              Pensar mejor, <em>recordar siempre.</em>
            </span>
            <span className="y-onb-dark">
              Orden que <em>te acompaña.</em>
            </span>
          </p>
        ) : null}
        <header className="y-head">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className={`${hero ? "y-subtitle" : "y-title"} outline-none focus-visible:shadow-none!`}
          >
            {title}
          </h1>
          {subtitle ? (
            <p id={subtitleId} className="y-muted">
              {subtitle}
            </p>
          ) : null}
          {note}
        </header>
        <div className="y-onb-body">{children}</div>
        {footer ? (
          <div className="y-onb-foot">
            {/* El velo del kit bajo la acción pegada (celular): lo que pasa por detrás se
                desenfoca y se desvanece. En pantallas anchas no se dibuja. */}
            <i className="y-fade-floor y-onb-veil" aria-hidden />
            {footer}
          </div>
        ) : null}
        {after ? <div className="y-onb-after">{after}</div> : null}
      </div>
    );
  }

  return (
    <div
      /*
       * Mobile (≤640): full-width column sobre canvas ivory, sin card.
       * Desktop (≥640): se vuelve card blanca con shadow-soft + radius-lg
       * + margen vertical para separar del header sticky. Resuelve el
       * "sparse" de columna angosta sobre canvas; la card ancla el
       * contenido y deja el fondo vivo visible alrededor.
       */
      className={cn(
        "anim-fade-up mx-auto flex w-full max-w-[480px] flex-1 flex-col gap-10 px-6 py-8",
        "sm:my-10 sm:max-w-[560px] sm:rounded-[var(--radius-lg)] sm:bg-[var(--color-bg)] sm:px-12 sm:py-12 sm:shadow-soft",
        className,
      )}
    >
      <header className="flex flex-col gap-3">
        {/* Template literal (no cn): tailwind-merge trataría `text-display`/
            `text-title` y `text-[var(--color-ink-deep)]` como `text-*` en
            conflicto y descartaría el de tamaño.
            El título recibe el foco por código y no lleva anillo. Va con `!` porque
            el anillo global (`:focus-visible` en globals.css) está fuera de las capas
            de Tailwind y le ganaba a `shadow-none`: el recuadro aparecía igual. */}
        <h1
          ref={headingRef}
          tabIndex={-1}
          className={`${hero ? "text-display" : "text-title"} text-[var(--color-ink-deep)] outline-none focus-visible:shadow-none!`}
        >
          {title}
        </h1>
        {subtitle ? (
          <p id={subtitleId} className="text-body text-[var(--color-ink-soft)]">
            {subtitle}
          </p>
        ) : null}
        {note}
      </header>
      <div className="flex flex-1 flex-col gap-6">
        {children}
        {after}
      </div>
      {footer ? <div className="pt-2">{footer}</div> : null}
    </div>
  );
}
