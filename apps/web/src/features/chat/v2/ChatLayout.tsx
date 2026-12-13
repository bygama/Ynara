"use client";

import "../chat.css";
import { type ReactNode, useEffect, useRef } from "react";

type Props = {
  /** La cabecera: el título de la charla y sus botones. */
  head: ReactNode;
  /** El hilo (o el inicio): scrollea solo y deja aire abajo con `--composer-h`. */
  children: ReactNode;
  /** El compositor (y lo que va pegado a él: la cita, un aviso). */
  dock: ReactNode;
};

/**
 * La estructura del Chat en el diseño nuevo (demo `chat.js`): la columna ancha
 * con la cabecera arriba y el compositor que flota sobre el pie del hilo, con el
 * velo debajo (DESIGN.md §4.6). El alto real del compositor va a
 * `--composer-h`, que usan el velo y el aire de abajo del hilo: el último mensaje
 * queda entero arriba del campo.
 */
export function ChatLayout({ head, children, dock }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const el = dockRef.current;
    if (!root || !el || typeof ResizeObserver === "undefined") return;
    let last = 0;
    const ro = new ResizeObserver(() => {
      const h = Math.round(el.offsetHeight);
      if (!h || h === last) return;
      last = h;
      root.style.setProperty("--composer-h", `${h}px`);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={rootRef} className="y-chat">
      <div className="y-chat-head">{head}</div>
      <div className="y-chat-body">
        {children}
        <i className="y-fade-floor" aria-hidden />
        <div ref={dockRef} className="y-chat-dock">
          {dock}
        </div>
      </div>
    </div>
  );
}
