"use client";

import type { CSSProperties } from "react";
import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { cn } from "@/lib/cn";
import "./DeckGallery.css";

export type GalleryImage = {
  img: string;
  label?: string;
  alt: string;
  /**
   * "cover" (default) = llena el marco, recorta lo que sobre — para fotos
   * reales pensadas para sangrar. "contain" = la imagen ENTERA siempre
   * visible, sin recortar — usalo para piezas con texto/UI que no puede
   * perder borde (posts, historias, capturas de pantalla, OOH con QR).
   */
  fit?: "cover" | "contain";
  /**
   * Proporción real de la imagen (ej. "4/5", "3/2", "9/16"). Con `fit:
   * "contain"`, el MARCO adopta esta proporción (en vez de estirarse al
   * alto/ancho completo de la celda) para que no queden franjas de letterbox
   * — la imagen ocupa el marco casi entero, centrada en la lámina.
   */
  aspect?: string;
  /** Qué parte se ve si la foto se recorta (`object-position`). */
  position?: string;
};

/** Ancho sobre alto de una pieza entera: «4/5» es 0,8. */
const ratio = (aspect = "1/1") => {
  const [wide = 1, tall = 1] = aspect.split("/").map(Number);
  return wide / tall;
};

/**
 * Galería de imágenes del deck: una fila de 1..N imágenes GRANDES que llenan el
 * centro de la lámina, con un rótulo chico bajo cada una. NINGÚN título las tapa —
 * el eyebrow (sección) va arriba y un caption opcional al pie. Pensada para las
 * láminas de evento/lanzamiento donde la imagen manda y la palabra sólo rotula
 * "qué es". Mundo oscuro. Si una imagen no trae `img`, muestra un placeholder.
 */
export function DeckGallery({
  eyebrow,
  images,
  caption,
  className,
  layout,
  columns,
}: {
  eyebrow?: string;
  images: ReadonlyArray<GalleryImage>;
  caption?: string;
  /** Clase extra para el grid — p.ej. angostar una galería de 1 imagen vertical. */
  className?: string;
  /** `row`: piezas enteras del mismo alto. `mosaic`: la primera en grande, las demás al lado. */
  layout?: "row" | "mosaic";
  /** Reparto del ancho cuando no es parejo, p.ej. "1.4fr 1fr 1fr". */
  columns?: string;
}) {
  const vars = {
    "--template": columns,
    "--n": images.length,
    "--ratios": images.reduce((sum, it) => sum + ratio(it.aspect), 0),
  } as CSSProperties;
  return (
    <>
      {eyebrow ? <DeckEyebrow>{eyebrow}</DeckEyebrow> : null}

      <ul
        className={cn("deck-gallery__grid", layout && `deck-gallery__grid--${layout}`, className)}
        data-count={images.length}
        style={vars}
      >
        {images.map((it) => (
          <li className="deck-gallery__item" data-reveal key={it.img || it.alt}>
            <figure className="deck-gallery__figure">
              <span
                className={
                  it.aspect ? "deck-gallery__frame deck-gallery__frame--fit" : "deck-gallery__frame"
                }
                style={it.aspect ? { aspectRatio: it.aspect } : undefined}
              >
                {it.img ? (
                  <img
                    className="deck-gallery__img"
                    src={it.img}
                    alt={it.alt}
                    loading="lazy"
                    decoding="async"
                    style={{ objectFit: it.fit, objectPosition: it.position }}
                  />
                ) : (
                  <span className="deck-gallery__placeholder" aria-hidden>
                    <span className="deck-gallery__placeholder-mark" />
                    <span className="deck-gallery__placeholder-text">Imagen</span>
                  </span>
                )}
              </span>
              {it.label ? (
                <figcaption className="deck-gallery__label">{it.label}</figcaption>
              ) : null}
            </figure>
          </li>
        ))}
      </ul>

      {caption ? (
        <p className="deck-gallery__caption" data-reveal>
          {caption}
        </p>
      ) : null}
    </>
  );
}
