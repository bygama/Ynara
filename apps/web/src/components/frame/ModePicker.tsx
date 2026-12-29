"use client";

import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import {
  type CSSProperties,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { Menu, type MenuTriggerProps } from "@/components/kit/Menu";
import { MODE_BY_ID, MODES, type ModeId } from "@/components/ui/modes";
import { useAutoModeEnabled, useNewChatMode } from "@/features/chat/autoMode";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { useActiveModeStore } from "@/stores/mode";
import { BREAKPOINTS } from "./breakpoints";

const AUTO_LABEL = "Auto";
const AUTO_DESC = "Ynara elige según lo que le pidas";

type Option = { id: ChatRequestMode; label: string; desc: string };

type Props = {
  /** Modo marcado. Por defecto, con qué arranca lo nuevo (Auto o el modo activo). */
  value?: ChatRequestMode;
  /**
   * Qué hacer al elegir. Por defecto fija el modo global (`useActiveModeStore`).
   * El chat lo usa para cambiar solo la charla abierta.
   */
  onPick?: (mode: ChatRequestMode) => void;
  /**
   * Muestra solo el diamante, sin el nombre ni el chevrón (el compositor del chat en el
   * celular): el nombre cortado («Producti…») no se leía. El nombre queda en el
   * `aria-label` del botón.
   */
  compact?: boolean;
  className?: string;
};

export type ModePickerHandle = { open: () => void };

/**
 * Selector de modo pegado a un campo de escritura (demo `main.js → modePick`).
 * En escritorio es un menú que nace del botón; en angosto, una hoja que sube.
 * Arriba va «Auto» si el backend lo ofrece. Al cambiar de modo, una onda del
 * color nuevo sale del diamante (sin ella con menos movimiento). Un solo
 * selector por pantalla (DESIGN.md §7).
 */
export const ModePicker = forwardRef<ModePickerHandle, Props>(function ModePicker(
  { value, onPick, compact = false, className },
  ref,
) {
  const autoEnabled = useAutoModeEnabled();
  const newChatMode = useNewChatMode();
  const activeMode = useActiveMode();
  const setMode = useActiveModeStore((s) => s.setMode);
  const setAuto = useActiveModeStore((s) => s.setAuto);
  const framed = useMediaQuery(BREAKPOINTS.framed);
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  // El <body> recién existe en el navegador: la hoja se monta después de hidratar.
  const [sheetHost, setSheetHost] = useState<HTMLElement | null>(null);
  useEffect(() => setSheetHost(document.body), []);

  useImperativeHandle(
    ref,
    () => ({
      open: () => {
        // El menú del kit se abre desde su botón.
        if (framed) wrapRef.current?.querySelector<HTMLElement>('[aria-expanded="false"]')?.click();
        else setOpen(true);
      },
    }),
    [framed],
  );

  const current: ChatRequestMode = value ?? newChatMode;
  const isAuto = current === AUTO_MODE;
  const shownMode: ModeId = isAuto ? activeMode : (current as ModeId);
  const shownLabel = MODE_BY_ID[shownMode]?.label ?? shownMode;
  const name = isAuto ? `${AUTO_LABEL} · ${shownLabel}` : shownLabel;

  const options: Option[] = [
    ...(autoEnabled ? [{ id: AUTO_MODE, label: AUTO_LABEL, desc: AUTO_DESC } as Option] : []),
    ...MODES.map((m) => ({ id: m.id, label: m.label, desc: m.blurb })),
  ];

  const ripple = () => {
    const dot = dotRef.current;
    if (reduced || !dot) return;
    const r = dot.getBoundingClientRect();
    const el = document.createElement("i");
    el.className = "y-ripple";
    el.setAttribute("aria-hidden", "true");
    el.style.left = `${r.left + r.width / 2}px`;
    el.style.top = `${r.top + r.height / 2}px`;
    document.body.append(el);
    el.addEventListener("animationend", () => el.remove(), { once: true });
  };

  const pick = (mode: ChatRequestMode) => {
    setOpen(false);
    if (mode !== current) ripple();
    if (onPick) {
      onPick(mode);
      return;
    }
    if (mode === AUTO_MODE) setAuto();
    else setMode(mode as ModeId);
  };

  const dotStyle = { "--c": MODE_BY_ID[shownMode] ? `var(--m-${shownMode})` : undefined };

  const button = (props: Partial<MenuTriggerProps> | { "aria-haspopup": "dialog" }) => (
    <button
      type="button"
      className={cn("y-mode-pick", compact && "is-compact")}
      aria-label={
        isAuto
          ? `Modo automático, ahora ${shownLabel}. Cambiar`
          : `Modo ${shownLabel}, elegido por vos. Cambiar`
      }
      aria-expanded={open}
      onClick={() => setOpen((o) => !o)}
      {...props}
    >
      <span
        ref={dotRef}
        className={cn("y-dot", isAuto && "is-hollow")}
        style={dotStyle as CSSProperties}
      />
      {compact ? null : (
        <>
          <span>{name}</span>
          <KitIcon name="chevron" size={14} />
        </>
      )}
    </button>
  );

  return (
    <div ref={wrapRef} className={cn("y-mode-pick-wrap", className)}>
      {framed ? (
        <Menu
          label="Modo"
          side="top"
          trigger={button}
          items={options.map((o) => ({
            label: o.label,
            hint: o.desc,
            checked: o.id === current,
            leading: (
              <span
                className={cn("y-dot", o.id === AUTO_MODE && "is-hollow")}
                style={(o.id === AUTO_MODE ? {} : { "--c": `var(--m-${o.id})` }) as CSSProperties}
              />
            ),
            onSelect: () => pick(o.id),
          }))}
        />
      ) : (
        button({ "aria-haspopup": "dialog" })
      )}

      {/* La hoja va al <body>: abajo de 900 px el campo global está oculto y una
          hoja adentro de él no se vería. */}
      {sheetHost
        ? createPortal(
            <DragSheet
              open={open && !framed}
              onClose={() => setOpen(false)}
              title="¿Cómo te acompaño?"
            >
              <div className="y-opts">
                {options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className="y-opt"
                    aria-pressed={o.id === current}
                    onClick={() => pick(o.id)}
                  >
                    <span
                      className={cn("y-dot", o.id === AUTO_MODE && "is-hollow")}
                      style={
                        (o.id === AUTO_MODE
                          ? {}
                          : { "--c": `var(--m-${o.id})`, margin: "0 5px" }) as CSSProperties
                      }
                    />
                    <span>
                      <b>{o.label}</b>
                      <span>
                        {o.id === AUTO_MODE ? `${o.desc}. Ahora: ${shownLabel}.` : o.desc}
                      </span>
                    </span>
                    <span className="y-check">
                      <KitIcon name="check" size={12} strokeWidth={2} />
                    </span>
                  </button>
                ))}
              </div>
            </DragSheet>,
            sheetHost,
          )
        : null}
    </div>
  );
});
