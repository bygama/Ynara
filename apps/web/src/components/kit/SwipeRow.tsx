"use client";

import { type PointerEvent, type ReactNode, useRef } from "react";
import { cn } from "@/lib/cn";
import { KitIcon, type KitIconName } from "./KitIcon";
import { motion } from "./micro";

export type SwipeAction = { label: string; icon: KitIconName; run: () => void };

export type SwipeRowProps = {
  /** Deslizando hacia la derecha. */
  right?: SwipeAction;
  /** Deslizando hacia la izquierda. */
  left?: SwipeAction;
  className?: string;
  /** La fila. Tiene que ofrecer lo mismo con un botón: esto es solo un atajo. */
  children: ReactNode;
};

/** Cuánto se corre el dedo antes de decidir si desliza la fila o la pantalla. */
const LOCK_PX = 12;
/** Pasada esta parte del ancho, soltar hace la acción. */
const ARM = 0.35;

/**
 * Deslizar una fila con el dedo para hacer algo. Con el mouse y el teclado no hace nada, y
 * el lector de pantalla no la ve.
 */
export function SwipeRow({ right, left, className, children }: SwipeRowProps) {
  const front = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; dx: number; on: boolean } | null>(null);
  const swiped = useRef(false);
  const back = useRef(0);

  const move = (dx: number) => {
    const el = front.current;
    if (!el) return;
    el.style.translate = dx ? `${dx.toFixed(1)}px 0` : "";
    el.parentElement?.classList.toggle("is-armed", Math.abs(dx) > el.offsetWidth * ARM);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    swiped.current = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, on: false };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    const dx = event.clientX - d.x;
    if (!d.on) {
      if (Math.hypot(dx, event.clientY - d.y) < LOCK_PX) return;
      if (Math.abs(dx) <= Math.abs(event.clientY - d.y)) {
        drag.current = null;
        return;
      }
      d.on = true;
      swiped.current = true;
      window.clearTimeout(back.current);
      event.currentTarget.classList.add("is-live", "is-dragging");
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    // Hacia un lado sin acción, resistencia elástica (como la hoja hacia arriba).
    const free = dx > 0 ? right : left;
    d.dx = free ? dx : Math.sign(dx) * 18 * Math.log1p(Math.abs(dx) / 18);
    move(d.dx);
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.id) return;
    drag.current = null;
    const box = event.currentTarget;
    box.classList.remove("is-dragging");
    // Recortada solo mientras se mueve: quieta, el anillo de foco de la fila se ve entero.
    back.current = window.setTimeout(
      () => box.classList.remove("is-live"),
      motion("smooth").duration,
    );
    const width = front.current?.offsetWidth ?? 0;
    const done = event.type === "pointerup" && Math.abs(d.dx) > width * ARM;
    move(0);
    if (done) (d.dx > 0 ? right : left)?.run();
  };

  const side = (action: SwipeAction, at: "right" | "left") => (
    <span className={cn("y-swipe-act", `is-${at}`)} aria-hidden>
      <KitIcon name={action.icon} size={18} />
      {action.label}
    </span>
  );
  return (
    <div
      className={cn("y-swipe", className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(event) => {
        // Soltar después de deslizar no toca además la fila.
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div ref={front} className="y-swipe-in">
        {right ? side(right, "right") : null}
        {children}
        {left ? side(left, "left") : null}
      </div>
    </div>
  );
}
