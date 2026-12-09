import { create } from "zustand";

/**
 * Ventana del outro del onboarding (issue #180): `true` desde que el cierre
 * pasa hasta que el layout de `/onboarding` se desmonta al navegar a `/hoy`.
 *
 * El hook de cierre commitea `onboardingCompleted` antes de mostrar el outro
 * (el guard de `(app)` lo necesita para dejar entrar a `/hoy`), y el layout de
 * `/onboarding` redirige a cualquier user completo. Este flag le dice al layout
 * que ese user está en su celebración: que renderice el outro y deje que el
 * outro navegue a `/hoy?welcome=true`.
 *
 * Solo en memoria, sin `persist`: un reload en pleno outro cae en el redirect
 * normal a `/hoy`, que es lo correcto para un user ya completo.
 */
type CelebrationState = { celebrating: boolean };
type CelebrationActions = {
  start: () => void;
  end: () => void;
};

export const useCelebrationStore = create<CelebrationState & CelebrationActions>()((set) => ({
  celebrating: false,
  start: () => set({ celebrating: true }),
  end: () => set({ celebrating: false }),
}));
