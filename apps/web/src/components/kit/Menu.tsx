"use client";

import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { type Align, type Anchor, Anchored, anchorTo, type Side, useTypeAhead } from "./Floating";
import { KitIcon, type KitIconName } from "./KitIcon";

export type MenuAction = {
  label: string;
  /** Una línea debajo que explica la opción. */
  hint?: string;
  icon?: KitIconName;
  /** En vez de un ícono: el diamante de un modo. */
  leading?: ReactNode;
  /** El atajo de teclado, a la derecha. */
  shortcut?: string;
  /** Con esto es una opción excluyente: la elegida lleva el tilde. */
  checked?: boolean;
  danger?: boolean;
  /** No hace nada, pero el teclado llega igual: `hint` dice por qué. */
  disabled?: boolean;
  onSelect: () => void;
};
export type MenuEntry = MenuAction | "separator";

function MenuList({
  id,
  label,
  items,
  from,
  onClose,
}: {
  id: string;
  label: string;
  items: readonly MenuEntry[];
  /** Por dónde entra el foco cuando no hay una opción elegida. */
  from: "first" | "last";
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const typeAhead = useTypeAhead();
  const actions = items.filter((i): i is MenuAction => i !== "separator");
  const start =
    actions.find((a) => a.checked) ?? (from === "last" ? actions[actions.length - 1] : actions[0]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    let to: number;
    if (event.key === "ArrowDown") to = (at + 1) % buttons.length;
    else if (event.key === "ArrowUp") to = (at - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = buttons.length - 1;
    else {
      const labels = actions.map((a) => a.label);
      to = typeAhead(event.nativeEvent, labels, at);
      if (to < 0) return;
    }
    event.preventDefault();
    buttons[to]?.focus();
  };

  return (
    <div
      ref={ref}
      id={id}
      role="menu"
      tabIndex={-1}
      aria-label={label}
      className="y-menu-list"
      onKeyDown={onKeyDown}
    >
      {items.map((item, i) => {
        if (item === "separator") {
          // biome-ignore lint/suspicious/noArrayIndexKey: un separador no tiene otra identidad que su lugar.
          return <hr key={i} className="y-menu-sep" />;
        }
        const { label: text, hint, icon, leading, shortcut, checked, danger, disabled } = item;
        return (
          <button
            key={text}
            type="button"
            {...(checked === undefined
              ? { role: "menuitem" }
              : { role: "menuitemradio", "aria-checked": checked })}
            tabIndex={-1}
            data-autofocus={item === start ? "" : undefined}
            aria-disabled={disabled || undefined}
            className={cn("y-menuitem y-press", danger && "is-danger")}
            onClick={() => {
              if (disabled) return;
              // Primero cierra: el foco vuelve al botón antes de lo que la acción abra.
              onClose();
              item.onSelect();
            }}
          >
            {leading ?? (icon ? <KitIcon name={icon} size={18} /> : null)}
            <span className="y-menuitem-main">
              <span className="y-menuitem-label">{text}</span>{" "}
              {hint ? <span className="y-row-sub">{hint}</span> : null}
            </span>
            {shortcut ? <kbd className="y-kbd">{shortcut}</kbd> : null}
            {checked ? <KitIcon name="check" size={16} strokeWidth={2} /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Lo que hay que ponerle al botón que abre el menú. */
export type MenuTriggerProps = {
  ref: Ref<HTMLButtonElement>;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
  onClick: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

export type MenuProps = {
  /** Nombre del menú y título de la hoja en el celular. */
  label: string;
  items: readonly MenuEntry[];
  /** El botón: `trigger={(props) => <Button {...props}>Más</Button>}`. */
  trigger: (props: MenuTriggerProps) => ReactNode;
  side?: Side;
  align?: Align;
};

/**
 * Menú de un botón; en el celular, una hoja. Flechas, Inicio y Fin, y la letra con que
 * empieza cada opción. Escape cierra solo el menú y devuelve el foco al botón.
 */
export function Menu({ label, items, trigger, side, align }: MenuProps) {
  const id = useId();
  const [from, setFrom] = useState<"first" | "last" | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const anchor = useMemo(() => anchorTo(button), []);
  const close = () => setFrom(null);
  const open = from !== null;
  return (
    <>
      {trigger({
        ref: button,
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": open ? id : undefined,
        onClick: () => setFrom(open ? null : "first"),
        onKeyDown: (event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setFrom(event.key === "ArrowDown" ? "first" : "last");
        },
      })}
      <Anchored
        kind="menu"
        open={open}
        onClose={close}
        anchor={anchor}
        title={label}
        side={side}
        align={align}
      >
        <MenuList id={id} label={label} items={items} from={from ?? "first"} onClose={close} />
      </Anchored>
    </>
  );
}

/** Lo que tarda apretar largo y cuánto se puede correr el dedo (igual que en el chat). */
const HOLD_MS = 450;
const DRIFT_PX = 10;

export type ActionMenuProps = {
  /** De qué son las acciones: «Acciones de Dentista». */
  label: string;
  items: readonly MenuEntry[];
  className?: string;
  children: ReactNode;
};

/**
 * Las acciones de algo con el clic derecho, la tecla de menú o apretando largo. Es un
 * atajo: lo mismo tiene que estar también a la vista. Con texto elegido o con Mayús, el
 * clic derecho sigue siendo el del navegador.
 */
export function ActionMenu({ label, items, className, children }: ActionMenuProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const last = useRef({ x: 0, y: 0 });
  const back = useRef<HTMLElement | null>(null);
  const press = useRef<{ timer: number; x: number; y: number; held: boolean } | null>(null);
  const touching = useRef(false);

  const anchor = useMemo<Anchor>(
    () => ({
      box: () => {
        const { x, y } = last.current;
        return { left: x, right: x, top: y, bottom: y, width: 0 };
      },
      element: () => back.current,
      toggles: false,
    }),
    [],
  );
  const openAt = (x: number, y: number) => {
    const active = document.activeElement as HTMLElement | null;
    back.current = box.current?.contains(active)
      ? active
      : (box.current?.querySelector<HTMLElement>("a[href], button:enabled") ?? null);
    last.current = { x, y };
    setPoint({ x, y });
  };
  const close = () => setPoint(null);
  const letGo = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  useEffect(
    () => () => {
      if (press.current) window.clearTimeout(press.current.timer);
    },
    [],
  );

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // El menú y su hoja también son hijos de este nodo.
    if (point) {
      event.preventDefault();
      return;
    }
    if (target.closest("input, textarea, [contenteditable]")) return;
    // Apretar largo también lo dispara en Android: ahí manda el temporizador de abajo.
    if (touching.current) {
      event.preventDefault();
      return;
    }
    const byMouse = event.button === 2 || event.ctrlKey;
    const picked = window.getSelection();
    if (byMouse && (event.shiftKey || (picked?.toString() && picked.containsNode(target, true)))) {
      return;
    }
    event.preventDefault();
    if (byMouse) {
      openAt(event.clientX, event.clientY);
      return;
    }
    // Con la tecla de menú no hay puntero: nace del control que tiene el foco.
    const r = target.getBoundingClientRect();
    openAt(r.left, r.bottom);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    letGo();
    press.current = null;
    touching.current = event.pointerType === "touch";
    if (!touching.current || point || !event.isPrimary) return;
    const { clientX: x, clientY: y } = event;
    const timer = window.setTimeout(() => {
      if (press.current) press.current.held = true;
      openAt(x, y);
    }, HOLD_MS);
    press.current = { timer, x, y, held: false };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (p && Math.hypot(event.clientX - p.x, event.clientY - p.y) > DRIFT_PX) letGo();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: suma un atajo a lo que envuelve; los controles con nombre y teclado son sus hijos.
    <div
      ref={box}
      className={cn("y-actionable", className)}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onTouchEnd={(event) => {
        // El dedo que abrió el menú, al levantarse, no toca además la fila de abajo.
        if (press.current?.held) event.preventDefault();
        press.current = null;
        touching.current = false;
      }}
    >
      {children}
      <Anchored kind="menu" open={point !== null} onClose={close} anchor={anchor} title={label}>
        <MenuList id={id} label={label} items={items} from="first" onClose={close} />
      </Anchored>
    </div>
  );
}
