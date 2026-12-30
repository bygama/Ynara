"use client";

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { DragSheet, NARROW } from "./DragSheet";
import { topDialog } from "./ToastStack";

/**
 * Lo que flota (ayudas, menús, desplegables). Interno del kit: las pantallas usan
 * `Tooltip`, `Menu`, `Popover`, `Select`, `Combobox` y `ActionMenu`.
 *
 * Se dibuja al lado de su botón, no en el `<body>`: con una hoja abierta (`<dialog>` modal)
 * lo que queda afuera de ella no recibe clics ni foco. La API Popover lo sube a la capa
 * superior; sin ella queda `position: fixed`, y no se sale de la hoja, que recorta.
 */

export type Side = "top" | "bottom";
export type Align = "start" | "center" | "end";
type Box = { left: number; right: number; top: number; bottom: number; width: number };
/** De dónde nace: un botón, o un punto de la pantalla (el clic derecho). */
export type Anchor = {
  box: () => Box | undefined;
  /** A quién vuelve el foco. */
  element: () => HTMLElement | null;
  /** Ese elemento lo abre y lo cierra: tocarlo no cuenta como tocar afuera. */
  toggles: boolean;
};

export const anchorTo = (ref: RefObject<HTMLElement | null>): Anchor => ({
  box: () => ref.current?.getBoundingClientRect(),
  element: () => ref.current,
  toggles: true,
});

/** Aire con el botón y con los bordes. */
const GAP = 8;

type Placement = {
  side: Side;
  align: Align;
  matchWidth: boolean;
  /** Tope de alto, para listas muy largas; sin él, todo el lugar que haya. */
  maxHeight: number;
};

function place(
  el: HTMLElement,
  anchor: Anchor,
  { side, align, matchWidth, maxHeight }: Placement,
): void {
  const a = anchor.box();
  const inner = el.firstElementChild;
  if (!a || !inner) return;
  let left = GAP;
  let top = GAP;
  let right = document.documentElement.clientWidth - GAP;
  let bottom = window.innerHeight - GAP;
  const sheet = el.hasAttribute("popover") ? null : el.closest("dialog")?.getBoundingClientRect();
  if (sheet) {
    left = Math.max(left, sheet.left + GAP);
    top = Math.max(top, sheet.top + GAP);
    right = Math.min(right, sheet.right - GAP);
    bottom = Math.min(bottom, sheet.bottom - GAP);
  }
  el.style.minWidth = matchWidth ? `${a.width}px` : "";
  el.style.maxWidth = `${right - left}px`;
  const width = el.offsetWidth;
  // El alto entero, aunque ahora esté recortado y scrolleado.
  const height = Math.min(maxHeight, el.offsetHeight - inner.clientHeight + inner.scrollHeight);
  const below = bottom - a.bottom - GAP;
  const above = a.top - GAP - top;
  const wanted = side === "bottom" ? below : above;
  const other = side === "bottom" ? above : below;
  const flip = height > wanted && other > wanted;
  const onTop = (side === "top") !== flip;
  const room = Math.max(0, onTop ? above : below);
  const shown = Math.min(height, room);
  const x =
    align === "start" ? a.left : align === "end" ? a.right - width : (a.left + a.right - width) / 2;
  const at = {
    x: Math.max(left, Math.min(x, right - width)),
    y: onTop ? a.top - GAP - shown : a.bottom + GAP,
  };
  el.dataset.side = onTop ? "top" : "bottom";
  el.style.setProperty("--float-max", `${Math.min(room, maxHeight)}px`);
  el.style.left = `${at.x}px`;
  el.style.top = `${at.y}px`;
  // Sin la capa superior, un ancestro que se movió con `transform` corre el origen.
  const got = el.getBoundingClientRect();
  if (Math.abs(got.left - at.x) > 0.5 || Math.abs(got.top - at.y) > 0.5) {
    el.style.left = `${2 * at.x - got.left}px`;
    el.style.top = `${2 * at.y - got.top}px`;
  }
}

/** Lo que flota abierto, de abajo hacia arriba: Escape cierra solo lo de arriba. */
const layers: HTMLElement[] = [];

/** ¿Hay un diálogo abierto por encima de esto? Entonces las teclas y los clics son de él. */
function covered(el: HTMLElement): boolean {
  const dialog = topDialog();
  return dialog !== null && !dialog.contains(el);
}

export type FloatingProps = Partial<Placement> & {
  anchor: Anchor;
  /** Pedido de cierre: Escape, tocar afuera, salir con el Tab. */
  onClose: () => void;
  /**
   * `menu`: el Tab cierra. `panel`: se recorre con el Tab y cierra al salir. `hint`: una
   * ayuda; no toma el teclado ni los clics de nadie.
   */
  kind: "menu" | "panel" | "hint";
  className?: string;
  children: ReactNode;
};

export function Floating({
  anchor,
  onClose,
  kind,
  side = "bottom",
  align = "start",
  matchWidth = false,
  maxHeight = Number.POSITIVE_INFINITY,
  className,
  children,
}: FloatingProps) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ anchor, onClose, side, align, matchWidth, maxHeight });
  latest.current = { anchor, onClose, side, align, matchWidth, maxHeight };
  const held = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (typeof el.showPopover === "function") {
      el.setAttribute("popover", "manual");
      el.showPopover();
    }
    // En desarrollo, React desmonta y vuelve a montar: el foco sigue donde estaba.
    held.current?.focus({ preventScroll: true });
    held.current = null;
    const update = () => place(el, latest.current.anchor, latest.current);
    update();
    const onScroll = (event: Event) => {
      if (!el.contains(event.target as Node)) update();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", update);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", update);
      ro?.disconnect();
      // Al cerrarse con el foco adentro, vuelve al botón (antes de que React saque el nodo).
      if (el.contains(document.activeElement)) {
        held.current = document.activeElement as HTMLElement;
        latest.current.anchor.element()?.focus({ preventScroll: true });
      }
      if (el.hasAttribute("popover")) el.hidePopover();
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || kind === "hint") return undefined;
    layers.push(el);
    const inside = (node: EventTarget | null) =>
      el.contains(node as Node | null) ||
      (latest.current.anchor.toggles &&
        Boolean(latest.current.anchor.element()?.contains(node as Node | null)));
    const onKeyDown = (event: KeyboardEvent) => {
      if (layers[layers.length - 1] !== el || covered(el)) return;
      if (event.key === "Escape" && !event.isComposing) {
        // Cancelada acá, la tecla no llega al <dialog>: cierra esto y no la hoja.
        event.preventDefault();
        event.stopPropagation();
        latest.current.onClose();
      } else if (event.key === "Tab" && kind === "menu") {
        // Desde el botón, el Tab sigue al control que viene después.
        latest.current.anchor.element()?.focus({ preventScroll: true });
        latest.current.onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target) && !covered(el)) latest.current.onClose();
    };
    const onFocusOut = (event: FocusEvent) => {
      // Volver a su control es lo que hace esto mismo al desmontarse: no es la persona
      // yéndose a otro lado.
      if (event.relatedTarget === latest.current.anchor.element()) return;
      if (event.relatedTarget && !inside(event.relatedTarget) && !covered(el)) {
        latest.current.onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    el.addEventListener("focusout", onFocusOut);
    return () => {
      layers.splice(layers.indexOf(el), 1);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("focusout", onFocusOut);
    };
  }, [kind]);

  return (
    <div ref={ref} className="y-float">
      <div className={cn("y-float-in", className)}>{children}</div>
    </div>
  );
}

const FOCUSABLE =
  'button:not(:disabled, [tabindex="-1"]), a[href], input:not(:disabled), select, textarea, [tabindex="0"]';

export type AnchoredProps = Omit<FloatingProps, "kind"> & {
  kind: "menu" | "panel";
  open: boolean;
  /** Título de la hoja en el celular; en escritorio, el nombre del panel. */
  title: string;
  id?: string;
};

/**
 * Un panel que nace de un botón; hasta 640 px, una hoja. Al abrir, el foco va a lo marcado
 * con `data-autofocus` o, si no hay, al primer control.
 */
export function Anchored({ open, title, id, children, ...floating }: AnchoredProps) {
  const narrow = useMediaQuery(NARROW);
  const content = useRef<HTMLDivElement>(null);
  // El <dialog> de la hoja se monta la primera vez que se abre, no uno por fila de una lista.
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);

  // La hoja, al cerrarse, devuelve el foco a quien lo tenía cuando se abrió. Safari no
  // enfoca un botón al tocarlo, así que se lo da antes (los efectos de la hoja van después).
  const { anchor } = floating;
  useLayoutEffect(() => {
    if (open && narrow) anchor.element()?.focus({ preventScroll: true });
  }, [open, narrow, anchor]);

  useEffect(() => {
    if (!open) return;
    const panel = content.current;
    const target =
      panel?.querySelector<HTMLElement>("[data-autofocus]") ??
      panel?.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus({ preventScroll: true });
  }, [open]);

  if (narrow) {
    return open || used ? (
      <DragSheet open={open} onClose={floating.onClose} title={title}>
        <div ref={content} id={id} className="y-float-sheet">
          {children}
        </div>
      </DragSheet>
    ) : null;
  }
  return open ? (
    <Floating {...floating}>
      <div
        ref={content}
        id={id}
        {...(floating.kind === "panel" ? { role: "dialog", "aria-label": title } : {})}
      >
        {children}
      </div>
    </Floating>
  ) : null;
}

/** Sin tildes ni mayúsculas, para buscar. */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const TYPE_AHEAD_MS = 500;

/**
 * Saltar en una lista a lo que empieza con lo que se teclea. Repetir una letra pasa a la
 * siguiente que empieza así. Devuelve el lugar, o -1 si la tecla no es para esto.
 */
export function useTypeAhead() {
  const typed = useRef({ text: "", at: 0 });
  return useCallback((event: KeyboardEvent, labels: readonly string[], from: number): number => {
    if (event.ctrlKey || event.metaKey || event.altKey) return -1;
    if (!/^[\p{L}\p{N}]$/u.test(event.key)) return -1;
    const now = Date.now();
    const text =
      (now - typed.current.at > TYPE_AHEAD_MS ? "" : typed.current.text) + fold(event.key);
    typed.current = { text, at: now };
    const repeated = [...text].every((c) => c === text[0]);
    const start = Math.max(0, repeated ? from + 1 : from);
    const wanted = repeated ? (text[0] ?? "") : text;
    const order = labels.map((_, i) => (start + i) % labels.length);
    return order.find((i) => fold(labels[i] ?? "").startsWith(wanted)) ?? -1;
  }, []);
}
