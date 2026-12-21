"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { DECK_SLIDES, TOTAL_SLIDES } from "@/content/deck";
import { DeckContext } from "./deck-context";
import "./Deck.css";

/** Dónde empieza cada sección: los nudos del hilo. */
const SECTIONS = DECK_SLIDES.flatMap((s, i) =>
  i === 0 || DECK_SLIDES[i - 1]?.section !== s.section ? [{ start: i, name: s.section }] : [],
);
/** Lo que avanzó el hilo en la lámina `i`, de 0 a 1. */
const along = (i: number) => (TOTAL_SLIDES > 1 ? i / (TOTAL_SLIDES - 1) : 0);

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * DECK — presentación institucional a pantalla completa, navegada por TECLADO
 * (no por scroll): ←/→ · espacio · Re/Av Pág · Inicio/Fin, swipe táctil y click.
 * Una sola lámina activa por vez (crossfade); cada una reproduce su entrada al
 * activarse. Atrás, los dos mundos de la landing: la mesa marfil y la noche con
 * las ondas de la guía. Abajo, el hilo: el rombo lo recorre de punta a punta, de
 * azul a violeta, y cada nudo es el principio de una sección. Respeta
 * prefers-reduced-motion.
 */
export function Deck({ children }: { children: React.ReactNode }) {
  const [{ active, dir }, setState] = useState({ active: 0, dir: 1 });

  const go = useCallback(
    (i: number) =>
      setState((s) => {
        const n = clamp(i, 0, TOTAL_SLIDES - 1);
        return n === s.active ? s : { active: n, dir: n > s.active ? 1 : -1 };
      }),
    [],
  );
  const next = useCallback(
    () => setState((s) => ({ active: Math.min(s.active + 1, TOTAL_SLIDES - 1), dir: 1 })),
    [],
  );
  const prev = useCallback(
    () => setState((s) => ({ active: Math.max(s.active - 1, 0), dir: -1 })),
    [],
  );

  const ctx = useMemo(
    () => ({ active, total: TOTAL_SLIDES, dir, go, next, prev }),
    [active, dir, go, next, prev],
  );

  // ── Teclado (global; no necesita foco) ──────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      // Con un botón enfocado (un nudo del hilo, una flecha), Enter y espacio son suyos.
      if (t?.closest("button, a") && (e.key === "Enter" || e.key === " ")) return;
      switch (e.key) {
        case "ArrowRight":
        case "PageDown":
        case " ":
        case "Spacebar":
        case "Enter":
          e.preventDefault();
          next();
          break;
        case "ArrowLeft":
        case "PageUp":
          e.preventDefault();
          prev();
          break;
        case "Home":
          e.preventDefault();
          go(0);
          break;
        case "End":
          e.preventDefault();
          go(TOTAL_SLIDES - 1);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, go]);

  // ── Táctil (swipe) ──────────────────────────────────────────────────────
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.changedTouches[0];
    if (!t) return;
    touch.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current;
    if (!s) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) next();
      else prev();
    }
    touch.current = null;
  };

  // ── Click en el fondo → avanzar (los enlaces/botones no avanzan) ─────────
  const onStageClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest("a, button, [data-no-advance]")) return;
    next();
  };

  // `active` siempre queda acotado a [0, TOTAL_SLIDES - 1] por clamp/next/prev/go.
  const meta = DECK_SLIDES[active]!;
  const world = meta.world;
  const p = along(active);
  const current = SECTIONS.findLast((sec) => sec.start <= active);

  return (
    <DeckContext.Provider value={ctx}>
      <div className="deck" data-world={world} style={{ "--deck-p": p } as React.CSSProperties}>
        {/* Los dos mundos de la landing; se funden al cambiar de lámina. */}
        <div className="deck-world" aria-hidden>
          <div className="deck-world__mesa" />
          <div className="deck-world__noche">
            <i />
          </div>
        </div>

        {/* biome-ignore lint/a11y/useKeyWithClickEvents: navegación por teclado global (window) + flechas */}
        <section
          className="deck-stage"
          aria-label="Presentación de Ynara"
          onClick={onStageClick}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {children}
        </section>

        {/* Anuncio para lectores de pantalla al cambiar de lámina. */}
        <p className="sr-only" aria-live="polite">
          {`Diapositiva ${meta.id} de ${TOTAL_SLIDES}: ${meta.section}`}
        </p>

        {/* Chrome de navegación, discreto, adaptado al mundo de la lámina. */}
        <div className={`deck-chrome is-${world}`} data-no-advance>
          <div className="deck-chrome__brand">
            <YnaraLockup size={16} tone={world === "ivory" ? "light" : "dark"} />
          </div>
          <nav className="deck-thread" aria-label="Secciones">
            <span className="deck-thread__line" aria-hidden />
            {SECTIONS.map((sec) => (
              <button
                key={sec.start}
                type="button"
                className="deck-thread__knot"
                data-past={sec.start <= active || undefined}
                aria-current={sec === current ? "true" : undefined}
                style={{ left: `${along(sec.start) * 100}%` }}
                onClick={() => go(sec.start)}
                aria-label={`Ir a ${sec.name} (diapositiva ${sec.start + 1})`}
                title={sec.name}
              />
            ))}
            <span className="deck-thread__bead" style={{ left: `${p * 100}%` }} aria-hidden />
          </nav>
          <p className="deck-counter">
            <span className="deck-counter__section">{meta.section}</span>
            <span className="deck-counter__cur">{String(meta.id).padStart(2, "0")}</span>
            <span className="deck-counter__total">/{String(TOTAL_SLIDES).padStart(2, "0")}</span>
          </p>
          <div className="deck-chrome__nav">
            <button
              type="button"
              className="deck-arrow"
              onClick={prev}
              disabled={active === 0}
              aria-label="Diapositiva anterior"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none">
                <path
                  d="M15 5l-7 7 7 7"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className="deck-arrow"
              onClick={next}
              disabled={active === TOTAL_SLIDES - 1}
              aria-label="Diapositiva siguiente"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none">
                <path
                  d="M9 5l7 7-7 7"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </DeckContext.Provider>
  );
}
