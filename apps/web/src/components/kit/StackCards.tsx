"use client";

import { type CSSProperties, useState } from "react";
import { cn } from "@/lib/cn";

export type StackCard = {
  id: string;
  title: string;
  /** Dato chico arriba del título (y en la franja cuando la carta está atrás). */
  meta?: string;
  /**
   * El dato de la franja, si el de adelante es largo para ir junto al título
   * («Lo próximo · mañana 16 hs» → «Mañana 16 hs»). Sin él, `meta`.
   */
  tabMeta?: string;
  sub?: string;
  /** Lo que corre al tocar la carta cuando está adelante. */
  onClick?: () => void;
  /**
   * Tinte de la carta (uno de los `--tint-*`, con el AA medido con blanco encima:
   * `"var(--tint-vida)"`). Sin tinte, el del modo activo.
   */
  tint?: string;
};

type Props = {
  /** Recuerda qué carta quedó adelante entre montajes (una pila por clave). */
  memoryKey: string;
  /** Nombre del grupo para lectores de pantalla. */
  label: string;
  /** Hasta 3; las que sobran no se muestran. */
  cards: readonly StackCard[];
  className?: string;
};

/** Cuál quedó adelante en cada pila, mientras dura la pestaña. */
const frontByKey = new Map<string, string>();

/** Orden inicial: la que quedó adelante la última vez, si sigue estando. */
function initialOrder(key: string, ids: readonly string[]): string[] {
  const front = frontByKey.get(key);
  return front && ids.includes(front) ? [front, ...ids.filter((id) => id !== front)] : [...ids];
}

/**
 * Cartas apiladas como una billetera (demo `ui.js → stackCards`): la de adelante
 * en superficie de marca; al pasar el puntero (o con foco adentro) la pila se
 * abre; tocar una de atrás la trae adelante y tocar la de adelante corre su
 * `onClick`. Las de atrás muestran una franja con título y meta.
 */
export function StackCards({ memoryKey, label, cards, className }: Props) {
  const list = cards.slice(0, 3);
  const ids = list.map((c) => c.id);
  const [order, setOrder] = useState(() => initialOrder(memoryKey, ids));
  // Si cambian las cartas, las nuevas van al final y las que ya no están salen.
  const current = [
    ...order.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !order.includes(id)),
  ];

  const bringFront = (id: string) => {
    frontByKey.set(memoryKey, id);
    setOrder([id, ...current.filter((x) => x !== id)]);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: un grupo de cartas (botones), no un fieldset de formulario.
    <div
      role="group"
      aria-label={label}
      className={cn("y-stack", className)}
      style={{ "--n": list.length } as CSSProperties}
    >
      {list.map((card) => {
        const k = current.indexOf(card.id);
        const front = k === 0;
        const tabMeta = card.tabMeta ?? card.meta;
        return (
          <button
            key={card.id}
            type="button"
            className={cn("y-scard", front && "is-front", k === 1 && "is-second")}
            style={{ "--k": k, ...(card.tint ? { "--tint": card.tint } : null) } as CSSProperties}
            aria-label={
              front
                ? undefined
                : `Traer adelante: ${[card.title, tabMeta].filter(Boolean).join(", ")}`
            }
            onClick={() => (front ? card.onClick?.() : bringFront(card.id))}
          >
            {/* Sin ondas: la carta es chica y el texto la ocupa entera (§2.8). */}
            <span className="y-scard-brand" aria-hidden />
            <span className="y-scard-tab" aria-hidden>
              <b>{card.title}</b>
              {tabMeta ? <span>{tabMeta}</span> : null}
            </span>
            <span className="y-scard-body">
              {card.meta ? <span className="y-scard-meta">{card.meta}</span> : null}
              <span className="y-scard-title">{card.title}</span>
              {card.sub ? <span className="y-scard-sub">{card.sub}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
