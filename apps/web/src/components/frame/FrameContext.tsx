"use client";

import { createContext, useContext } from "react";

/**
 * Los huecos del marco que llena cada sección: el rincón, la pila, el abanico y
 * los accesos de la sección en el riel (`rail`, con `RailActions`).
 */
export type SlotName = "corner" | "stack" | "fan" | "rail";

/** Qué pidió una vista para un hueco: contenido propio o dejarlo vacío. */
export type SlotClaim = "content" | "empty";

/**
 * Acciones del marco que cualquier pantalla puede disparar (PRs 4–6). Fuera del
 * marco (la app de siempre) no hacen nada.
 */
export type FrameActions = {
  /** Abre la voz. `origin` es el elemento de donde crece (por defecto, el diamante del marco). */
  openVoice: (origin?: HTMLElement | null) => void;
  /** Abre la paleta ⌘K, opcionalmente con una búsqueda cargada. */
  openPalette: (query?: string) => void;
  /** Abre el selector de modo del campo global. */
  openModePicker: () => void;
  /**
   * Deja un comienzo escrito en el campo global, con el foco y el cursor al
   * final («Recordá que »). No manda nada. En Chat no hay campo global: no hace nada.
   */
  fillField: (text: string) => void;
};

export type FrameSlots = {
  /** El elemento donde se dibuja cada hueco (para el portal de `FrameSlot`); sin él, no se dibuja. */
  targets: Partial<Record<SlotName, HTMLElement | null>>;
  /** Una vista reclama un hueco; devuelve cómo soltarlo. */
  claim: (name: SlotName, kind: SlotClaim) => () => void;
};

const noop = () => {};
const NO_ACTIONS: FrameActions = {
  openVoice: noop,
  openPalette: noop,
  openModePicker: noop,
  fillField: noop,
};

export const FrameActionsContext = createContext<FrameActions>(NO_ACTIONS);
export const FrameSlotsContext = createContext<FrameSlots | null>(null);

/** `openVoice`, `openPalette`, `openModePicker` y `fillField`, desde cualquier pantalla del marco. */
export function useFrameActions(): FrameActions {
  return useContext(FrameActionsContext);
}
