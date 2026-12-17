"use client";

import {
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { GUIDE_COPY, GUIDE_SLIDES } from "./copy";
import { GuideStage } from "./GuideStages";
import "./guide.css";

type Props = {
  /**
   * Dónde vive: `page` es la tarjeta del póster al final del onboarding (título de la
   * página, foco al título al entrar); `dialog`, el diálogo ancho de Vos en la compu, y
   * `sheet`, la hoja de Vos en el celular (el `<dialog>` maneja Escape y el foco).
   * Página y diálogo van en dos columnas desde 900 px: el texto y la miniatura.
   */
  variant: "page" | "dialog" | "sheet";
  /** Rótulo de la acción en la última pantalla («Empezar», «Listo»). */
  finishLabel: string;
  /** Tocó la acción en la última pantalla. */
  onFinish: () => void;
  /**
   * Saltar la guía: con esto se ve «Saltar» y Escape salta. La hoja de Vos no lo pasa:
   * ya se cierra con su cruz, con Escape y con el fondo.
   */
  onSkip?: () => void;
};

const SLIDES = GUIDE_SLIDES;
const LAST = SLIDES.length - 1;

/** Teclas que no son de la guía: con un modificador o escribiendo en un campo. */
function isForeignKey(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return true;
  const target = event.target;
  return (
    target instanceof Element &&
    Boolean(target.closest("input, textarea, select, [contenteditable]"))
  );
}

/**
 * La guía de uso del diseño nuevo: cuatro pantallas apiladas en la misma celda (el alto
 * es el de la más alta, así nada salta) y solo la activa se ve. Al cambiar, la que se va
 * se funde y, recién después, la que llega sube con `--rise-y`; con teclado o con menos
 * movimiento, sin animar. El indicador son rayitas (pestañas, una sola parada de
 * Tab, flechas adentro). Flechas para moverse y, si se puede saltar, Escape.
 */
export function GuideSlides({ variant, finishLabel, onFinish, onSkip }: Props) {
  const id = useId();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  // Lo que se dispara con teclado no se anima (DESIGN.md §6.2).
  const [instant, setInstant] = useState(false);
  // Lo que se anuncia al cambiar (no al entrar: ahí el título ya tiene el foco).
  const [announced, setAnnounced] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const focusTab = useRef(false);
  const isLast = index === LAST;

  const go = useCallback(
    (next: number, fromPointer: boolean, fromTabs = false) => {
      const clamped = Math.max(0, Math.min(LAST, next));
      if (clamped === index) return;
      const slide = SLIDES[clamped];
      setInstant(!fromPointer);
      setIndex(clamped);
      // Con el foco en una rayita, el lector ya dice el título (el nombre de la rayita).
      if (slide) setAnnounced(fromTabs ? slide.sub : `${slide.title}. ${slide.sub}`);
    },
    [index],
  );

  // Al entrar como página, el foco va al título (como cada paso del onboarding): el
  // botón que cerró el paso anterior ya no está.
  useEffect(() => {
    if (variant !== "page") return;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus();
  }, [variant]);

  // Moverse con las flechas desde una rayita lleva el foco a la rayita nueva.
  // biome-ignore lint/correctness/useExhaustiveDependencies: corre cuando cambia la pantalla.
  useEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    tabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [index]);

  const onKey = useCallback(
    (event: KeyboardEvent | ReactKeyboardEvent) => {
      if (isForeignKey(event)) return;
      const target = event.target;
      const inTabs = target instanceof Node && Boolean(tabsRef.current?.contains(target));
      let next: number | null = null;
      if (event.key === "ArrowRight") next = index + 1;
      else if (event.key === "ArrowLeft") next = index - 1;
      else if (inTabs && event.key === "Home") next = 0;
      else if (inTabs && event.key === "End") next = LAST;
      else if (event.key === "Escape" && onSkip) {
        event.preventDefault();
        onSkip();
        return;
      }
      if (next === null) return;
      event.preventDefault();
      focusTab.current = inTabs;
      go(next, false, inTabs);
    },
    [go, index, onSkip],
  );

  // El teclado vale en toda la pantalla: como página, el foco puede quedar en el fondo;
  // en la hoja (modal, lo de atrás no recibe nada), el foco entra en «Cerrar», afuera de
  // la guía. Escape, sin `onSkip`, queda para el `<dialog>`.
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  function primary(event: MouseEvent<HTMLButtonElement>) {
    if (isLast) onFinish();
    // `detail` es 0 cuando lo apretó el teclado (Enter o espacio).
    else go(index + 1, event.detail > 0);
  }

  const Heading = variant === "page" ? "h1" : "h3";
  // El título de cada pantalla: el de la página en el onboarding; en el diálogo ancho
  // (sin título visible propio), al tamaño de subtítulo; en la hoja, que ya tiene el
  // suyo («Cómo usar Ynara», `--fs-sub`), al tamaño del texto en 600.
  const headingClass =
    variant === "page" ? "y-title" : variant === "dialog" ? "y-subtitle" : "y-guide-h";

  return (
    <section
      className={cn("y-guide", `is-${variant}`, (instant || reduced) && "is-instant")}
      aria-roledescription="carrusel"
      aria-label={GUIDE_COPY.title}
    >
      {/* La prueba: la miniatura de cada pantalla, apiladas en la misma celda. Es una
          ilustración (el ejemplo se dice en el texto). */}
      <div className="y-guide-stages" aria-hidden inert>
        {SLIDES.map((slide, i) => (
          <div
            key={slide.id}
            className={cn("y-guide-stage", `is-${slide.id}`, i === index && "is-active")}
          >
            <GuideStage slide={slide} />
          </div>
        ))}
      </div>

      <div className="y-guide-side">
        <div className="y-guide-slides">
          {SLIDES.map((slide, i) => {
            const active = i === index;
            return (
              <div
                key={slide.id}
                id={`${id}-p${i}`}
                role="tabpanel"
                aria-labelledby={`${id}-t${i}`}
                aria-hidden={active ? undefined : true}
                inert={!active}
                className={cn("y-guide-slide", active && "is-active")}
              >
                <header className="y-head">
                  <Heading
                    ref={active ? headingRef : undefined}
                    tabIndex={-1}
                    className={cn(headingClass, "outline-none focus-visible:shadow-none!")}
                  >
                    {slide.title}
                  </Heading>
                  <p className="y-muted">{slide.sub}</p>
                </header>
                <p className="sr-only">
                  {GUIDE_COPY.try} «{slide.example}»
                </p>
                {slide.more.length > 0 ? (
                  <ul className="y-guide-more" aria-label={GUIDE_COPY.more}>
                    {slide.more.map((line) => (
                      <li key={line}>«{line}»</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>

        <p className="sr-only" aria-live="polite">
          {announced}
        </p>

        <div ref={tabsRef} role="tablist" aria-label={GUIDE_COPY.tabs} className="y-guide-pager">
          {SLIDES.map((slide, i) => (
            <button
              key={slide.id}
              id={`${id}-t${i}`}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-controls={`${id}-p${i}`}
              aria-label={slide.title}
              tabIndex={i === index ? 0 : -1}
              onClick={(event) => go(i, event.detail > 0, true)}
            />
          ))}
        </div>

        <div className="y-guide-actions">
          {onSkip ? (
            <button type="button" className="y-btn y-btn-quiet" onClick={onSkip}>
              {GUIDE_COPY.skip}
            </button>
          ) : null}
          <button type="button" className="y-btn y-btn-primary" onClick={primary}>
            {isLast ? finishLabel : GUIDE_COPY.next}
          </button>
        </div>
      </div>
    </section>
  );
}
