"use client";

import { type ReactNode, useContext, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { FrameSlotsContext, type SlotName } from "./FrameContext";

type Props = {
  name: SlotName;
  /**
   * Lo que va en el hueco. `null` lo deja vacío (en el rincón: sin rincón, el
   * panel queda entero). Sin montar `FrameSlot`, el hueco muestra el ejemplo
   * neutro de la sección.
   */
  children: ReactNode | null;
};

/**
 * Llena un hueco del marco desde una pantalla (demo `app.slots.*`):
 *
 * ```tsx
 * <FrameSlot name="corner"><CornerChips title="Pedile a Ynara" chips={…} /></FrameSlot>
 * <FrameSlot name="stack"><StackCards memoryKey="hoy" label="Lo próximo" cards={…} /></FrameSlot>
 * <FrameSlot name="fan"><FanCards title="Pendientes" cards={…} /></FrameSlot>
 * <FrameSlot name="corner">{null}</FrameSlot>   // sin rincón
 * ```
 *
 * Es un portal: lo que va adentro sigue en el árbol de la pantalla (su estado,
 * su contexto y sus eventos), aunque se dibuje en el rincón o en la columna
 * derecha. Al desmontarse, el hueco vuelve al ejemplo neutro. El rincón existe
 * desde 900 px; la pila y el abanico, desde 1320 px: nada importante puede vivir
 * solo ahí. Fuera del marco (la app de siempre) no dibuja nada.
 */
export function FrameSlot({ name, children }: Props) {
  const slots = useContext(FrameSlotsContext);
  const empty = children === null;
  useLayoutEffect(() => {
    if (!slots) return;
    return slots.claim(name, empty ? "empty" : "content");
  }, [slots, name, empty]);

  const target = slots?.targets[name];
  if (empty || !target) return null;
  return createPortal(children, target);
}
