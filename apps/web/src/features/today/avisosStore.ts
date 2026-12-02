import { create } from "zustand";

/**
 * Qué pasó con un aviso que ya no está activo: el usuario lo llevó al chat
 * (aceptó) o lo descartó. Ynara no resuelve nada por su cuenta acá, así que el
 * estado dice solo lo que hizo la persona.
 */
export type AvisoOutcome = "chat" | "descartado";

/**
 * Estado compartido de avisos (anticipaciones) **ya vistos**, única fuente para
 * los tres consumidores que antes tenían estado propio y se desincronizaban:
 *  - `AnticipationsSection` (Hoy): aceptar o descartar una card.
 *  - `AvisosView` (/avisos): aceptar, descartar o deshacer un descarte.
 *  - `SidebarNav` (AppNav) y `HoyHub`: el badge de pendientes.
 *
 * Lo que pasa en uno se refleja en los otros (descartar en Hoy lo deja como
 * descartado en /avisos, y el badge baja). En memoria, no se persiste: espeja
 * el comportamiento de sesión del mock actual (sin backend), pero compartido.
 * Cuando exista el endpoint, el set de pendientes saldrá del server.
 */
type AvisosState = {
  resolved: Map<string, AvisoOutcome>;
  /** Saca un aviso de los activos y anota qué pasó (idempotente). */
  resolve: (id: string, outcome: AvisoOutcome) => void;
  /** Devuelve un aviso a los activos (el "Deshacer" de un descarte). */
  restore: (id: string) => void;
  reset: () => void;
};

export const useAvisosStore = create<AvisosState>((set) => ({
  resolved: new Map(),
  resolve: (id, outcome) => set((s) => ({ resolved: new Map(s.resolved).set(id, outcome) })),
  restore: (id) =>
    set((s) => {
      const resolved = new Map(s.resolved);
      resolved.delete(id);
      return { resolved };
    }),
  reset: () => set({ resolved: new Map() }),
}));
