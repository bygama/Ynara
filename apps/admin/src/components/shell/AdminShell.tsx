import type { ReactNode } from "react";
import { BottomBar } from "./BottomBar";
import { MobileTopbar } from "./MobileTopbar";
import { Rail } from "./Rail";

/**
 * Marco del panel (DESIGN.md v6). Desde 900px, un canal con el rail a la izquierda y el
 * contenido en un panel de Marfil; por debajo, una columna a pantalla completa con la
 * barra de secciones flotando abajo. El contenido scrollea con la página: el rail queda
 * pegado.
 */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <div className="admin-frame desk:p-4">
      <a
        href="#contenido"
        className="text-button sr-only z-[var(--z-toast)] rounded-[var(--radius-pill)] bg-[var(--color-bg)] px-4 py-3 text-[var(--color-ink)] shadow-lifted focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Ir al contenido
      </a>
      <div className="desk:grid desk:min-h-[calc(100dvh-2rem)] desk:grid-cols-[200px_minmax(0,1fr)] desk:gap-3.5 desk:rounded-[var(--radius-frame)] desk:bg-[var(--color-canal)] desk:p-3.5 desk:shadow-lifted">
        <div className="hidden desk:block">
          <Rail />
        </div>
        <div className="min-w-0 desk:rounded-[var(--radius-xl)] desk:bg-[var(--color-bg-canvas)] desk:shadow-soft">
          <MobileTopbar />
          <main
            id="contenido"
            tabIndex={-1}
            className="mx-auto w-full max-w-[var(--admin-main)] px-4 pb-28 pt-4 outline-none desk:px-12 desk:py-10"
          >
            {children}
          </main>
        </div>
      </div>
      <BottomBar />
    </div>
  );
}
