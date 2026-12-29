import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { clientStorage } from "@/lib/clientStorage";
import { useUserStore } from "@/stores/user";

type State = {
  /** Las cuentas que entraron con la bienvenida corta y todavía no contaron nada de sí. */
  pending: string[];
  add: (userId: string) => void;
  remove: (userId: string) => void;
};

/**
 * Quién tiene «Contame de vos» por delante. Vive en el dispositivo porque el backend no
 * dice si ya lo recibió, y una segunda vez no la guardaría: a quien lo contó en la
 * bienvenida de antes no se le ofrece.
 */
export const useAboutLaterStore = create<State>()(
  persist(
    (set) => ({
      pending: [],
      add: (userId) =>
        set((s) => ({ pending: [...s.pending.filter((x) => x !== userId), userId] })),
      remove: (userId) => set((s) => ({ pending: s.pending.filter((x) => x !== userId) })),
    }),
    { name: "ynara.onboarding.later", storage: createJSONStorage(() => clientStorage) },
  ),
);

/** ¿La cuenta que está adentro todavía puede contar de sí en `ABOUT_PATH`? */
export function useAboutPending(): boolean {
  const userId = useUserStore((s) => s.userId);
  return useAboutLaterStore((s) => userId !== null && s.pending.includes(userId));
}

/** Dónde se cuenta lo que la bienvenida ya no pregunta. */
export const ABOUT_PATH = "/tu/contame";
