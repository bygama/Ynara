"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { normalizeQuote } from "../quote";

/** Una respuesta de Ynara: lo único del hilo que se puede citar. */
export const ANSWER_SELECTOR = "[data-answer]";

/** El scroller del hilo: el botón nunca sale de lo que se ve de él. */
export const THREAD_SELECTOR = "[data-thread]";

/** Lo que oye un lector cuando aparece el botón. */
export const QUOTE_OFFER_ANNOUNCEMENT = "Podés citar lo que marcaste.";

/** Cuánto tiene que quedarse quieta la selección antes de ofrecer «Citar»: un doble o triple clic se asienta primero. */
const WAIT_MS = 250;
/** Alto del botón, la mitad de su ancho, la distancia a la selección y el margen que guarda con la ventana. */
const HEIGHT = 32;
const HALF_WIDTH = 40;
const GAP = 8;
const MARGIN = 8;

type Offer = { quote: string; x: number; y: number; below: boolean };

/** Lo que pide la selección de ahora: el pasaje que citaría y dónde se para el botón, o nada. */
function readSelection(): Offer | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const inside = node instanceof Element ? node : node.parentElement;
  // Las dos puntas en la misma respuesta: un arrastre que cruza preguntas o el pie no se cita.
  if (!inside?.closest(ANSWER_SELECTOR)) return null;
  const quote = normalizeQuote(selection.toString());
  if (quote === null) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  // Lo que se ve de la selección dentro del hilo. Si quedó toda fuera (se
  // scrolleó), no hay botón: nunca flota sobre la cabecera o el campo.
  const thread = inside.closest(THREAD_SELECTOR)?.getBoundingClientRect() ?? {
    top: 0,
    bottom: window.innerHeight,
  };
  const top = Math.max(rect.top, thread.top);
  const bottom = Math.min(rect.bottom, thread.bottom);
  if (bottom <= top) return null;
  const center = (rect.left + rect.right) / 2;
  const x = Math.min(
    Math.max(center, HALF_WIDTH + MARGIN),
    window.innerWidth - HALF_WIDTH - MARGIN,
  );
  // Arriba de lo que se ve de la selección si entra en el hilo; si no, debajo;
  // si tampoco, pegado arriba adentro del hilo.
  if (top - GAP - HEIGHT >= thread.top) return { quote, x, y: top - GAP, below: false };
  if (bottom + GAP + HEIGHT <= thread.bottom) return { quote, x, y: bottom + GAP, below: true };
  return { quote, x, y: thread.top + GAP, below: true };
}

/**
 * «Citar» sobre un pasaje elegido en una respuesta: un botón chico, 8 px
 * arriba de la selección (debajo si no hay lugar), que aparece 250 ms después
 * de soltar el mouse o la tecla que la armó, nunca en cada paso de un arrastre.
 * Se va cuando la selección se deshace o se aprieta en otro lado, y se
 * reubica al scrollear. Al apretarlo, el pasaje queda como cita arriba del
 * campo de escritura y la selección se suelta.
 *
 * Solo con mouse o trackpad: en una pantalla táctil la barra de selección del
 * sistema ocupa ese lugar. Es un botón de verdad, con su lugar en el orden del
 * Tab justo antes del campo de escritura.
 */
export function QuoteAction({ onQuote }: { onQuote: (quote: string) => void }) {
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => {
    if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
    let frame = 0;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setOffer(readSelection()));
    };
    const afterWait = () => {
      clearTimeout(wait);
      wait = setTimeout(measure, WAIT_MS);
    };
    const onSelectionChange = () => {
      if (document.getSelection()?.isCollapsed !== false) setOffer(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-quote-action]")) return;
      setOffer(null);
    };
    const passive = { passive: true } as const;
    document.addEventListener("pointerup", afterWait, passive);
    document.addEventListener("keyup", afterWait, passive);
    document.addEventListener("selectionchange", onSelectionChange, passive);
    document.addEventListener("pointerdown", onPointerDown, passive);
    document.addEventListener("scroll", measure, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(wait);
      document.removeEventListener("pointerup", afterWait);
      document.removeEventListener("keyup", afterWait);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("scroll", measure, { capture: true });
    };
  }, []);

  return (
    <>
      {/* Un lector se entera de que apareció el botón (está fuera del orden
          visual de la lectura). Región callada, sin `role="status"`: el único
          status del hilo es el anuncio de la respuesta en MessageList. */}
      <span aria-live="polite" className="sr-only">
        {offer ? QUOTE_OFFER_ANNOUNCEMENT : ""}
      </span>
      {offer ? <QuotePill offer={offer} onQuote={onQuote} onDone={() => setOffer(null)} /> : null}
    </>
  );
}

function QuotePill({
  offer,
  onQuote,
  onDone,
}: {
  offer: Offer;
  onQuote: (quote: string) => void;
  onDone: () => void;
}) {
  return (
    <div
      data-quote-action=""
      className={cn(
        "pointer-events-none fixed z-20 -translate-x-1/2",
        !offer.below && "-translate-y-full",
      )}
      style={{ left: offer.x, top: offer.y }}
    >
      <button
        type="button"
        // Sin esto, apretar soltaría la selección antes del clic.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          onQuote(offer.quote);
          document.getSelection()?.removeAllRanges();
          onDone();
        }}
        className={cn(
          "pointer-events-auto inline-flex h-8 items-center rounded-[var(--radius-pill)] bg-[var(--color-bg)] px-4 text-body-sm text-[var(--color-ink)] elev-3",
          "transition-[opacity,scale,color] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] starting:scale-[0.96] starting:opacity-0",
          "hover:text-[var(--color-accent-text)] active:scale-[0.96] active:duration-[var(--duration-instant)]",
          offer.below ? "origin-top" : "origin-bottom",
        )}
      >
        Citar
      </button>
    </div>
  );
}
