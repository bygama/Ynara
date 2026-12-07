import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Barra lateral de escritorio: expandida o colapsada a un riel de íconos.
 * Web-local y persistida, como `stores/theme.ts`. No hace falta pre-paint: el
 * shell recién se monta en el cliente después de hidratar (guard del layout de
 * `(app)`) y `persist` sobre localStorage rehidrata en forma síncrona, así que
 * el primer render del shell ya sale con el estado guardado.
 */
type SidebarState = { collapsed: boolean };
type SidebarActions = {
  setCollapsed: (collapsed: boolean) => void;
  toggle: () => void;
};

export const useSidebarStore = create<SidebarState & SidebarActions>()(
  persist(
    (set) => ({
      collapsed: false,
      setCollapsed: (collapsed) => set({ collapsed }),
      toggle: () => set((s) => ({ collapsed: !s.collapsed })),
    }),
    { name: "ynara.sidebar" },
  ),
);
