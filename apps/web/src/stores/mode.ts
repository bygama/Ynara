import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ModeId } from "@/components/ui/modes";

/**
 * Modo **activo** de la app, elegible desde el sidebar (paridad con el mockup:
 * el modo re-tiñe toda la UI vía `useActiveMode` → `LivingField`/orbe/acentos).
 *
 * `mode: null` = sin override manual → `useActiveMode` deriva del onboarding
 * (primer modo de interés). En cuanto el usuario elige un modo en el sidebar,
 * queda fijado acá y persiste.
 *
 * `auto`: las conversaciones nuevas arrancan en «Automático» (ADR-035). Es el
 * default; elegir un modo lo apaga y elegir «Automático» lo vuelve a prender.
 * Solo cuenta si el backend lo ofrece (`useNewChatMode`). `mode` sigue tiñendo
 * la app mientras tanto.
 */
type ActiveModeState = { mode: ModeId | null; auto: boolean };
type ActiveModeActions = {
  setMode: (mode: ModeId) => void;
  setAuto: () => void;
  reset: () => void;
};

export const useActiveModeStore = create<ActiveModeState & ActiveModeActions>()(
  persist(
    (set) => ({
      mode: null,
      auto: true,
      setMode: (mode) => set({ mode, auto: false }),
      setAuto: () => set({ auto: true }),
      reset: () => set({ mode: null, auto: true }),
    }),
    { name: "ynara.active-mode" },
  ),
);
