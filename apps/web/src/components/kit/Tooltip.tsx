"use client";

import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Anchor, Floating, type Side } from "./Floating";
import { isKeyboardFocus } from "./ToastStack";

/** Cuánto espera el puntero quieto, y cuánto aguanta para poder pasar a la ayuda. */
const SHOW_MS = 400;
const HIDE_MS = 120;

export type TooltipProps = {
  text: string;
  /** El atajo de teclado: «Ctrl K». */
  shortcut?: string;
  side?: Side;
  /** Un solo control, con su propio nombre: la ayuda no lo reemplaza. */
  children: ReactNode;
};

/**
 * Ayuda al pasar el puntero o llegar con el teclado, en lugar de `title`. En pantallas
 * táctiles no aparece: lo que dice no puede hacer falta para entender el control.
 */
export function Tooltip({ text, shortcut, side = "top", children }: TooltipProps) {
  const id = useId();
  const host = useRef<HTMLSpanElement>(null);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);
  const [named, setNamed] = useState(false);
  const anchor = useMemo<Anchor>(() => {
    const element = () => host.current?.firstElementChild as HTMLElement | null;
    return { element, toggles: false, box: () => element()?.getBoundingClientRect() };
  }, []);

  const later = (next: boolean, wait: number) => {
    window.clearTimeout(timer.current);
    const run = () => {
      const el = anchor.element();
      // Con su propio menú abierto, la ayuda estorba.
      if (next && el?.getAttribute("aria-expanded") === "true") return;
      setNamed((el?.getAttribute("aria-label") ?? el?.textContent) === text);
      setOpen(next);
    };
    if (wait) timer.current = window.setTimeout(run, wait);
    else run();
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return undefined;
    const el = anchor.element();
    const before = el?.getAttribute("aria-describedby");
    // Si la ayuda repite el nombre, solo se describe el atajo.
    if (el && (!named || shortcut)) {
      el.setAttribute("aria-describedby", before ? `${before} ${id}` : id);
    }
    // Sin cancelarla: en una hoja, la misma tecla tiene que poder cerrarla.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (before) el?.setAttribute("aria-describedby", before);
      else el?.removeAttribute("aria-describedby");
    };
  }, [open, named, shortcut, id, anchor]);

  const mine = (node: EventTarget | null) =>
    Boolean(anchor.element()?.contains(node as Node | null));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: solo escucha al control que envuelve; no es interactivo.
    <span
      ref={host}
      className="y-tip-host"
      onPointerOver={(event) => {
        if (event.pointerType === "touch") return;
        if (mine(event.target)) later(true, open ? 0 : SHOW_MS);
        else if (open) window.clearTimeout(timer.current);
      }}
      onPointerOut={(event) => {
        if (!mine(event.relatedTarget)) later(false, open ? HIDE_MS : 0);
      }}
      onPointerDown={() => later(false, 0)}
      onFocus={(event) => {
        if (mine(event.target) && isKeyboardFocus(event.target)) later(true, 0);
      }}
      onBlur={() => later(false, 0)}
    >
      {children}
      {open ? (
        <Floating
          kind="hint"
          anchor={anchor}
          onClose={() => setOpen(false)}
          side={side}
          align="center"
          className="y-tip"
        >
          <span role="tooltip" id={named ? undefined : id}>
            <span>{text}</span>
            {shortcut ? (
              <kbd id={named ? id : undefined} className="y-kbd">
                {shortcut}
              </kbd>
            ) : null}
          </span>
        </Floating>
      ) : null}
    </span>
  );
}
