"use client";

import { type ReactNode, type Ref, useId, useMemo, useRef, useState } from "react";
import { type Align, Anchored, anchorTo, type Side } from "./Floating";

/** Lo que hay que ponerle al botón que lo abre. */
export type PopoverTriggerProps = {
  ref: Ref<HTMLButtonElement>;
  "aria-haspopup": "dialog";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
  onClick: () => void;
};

export type PopoverProps = {
  /** Nombre del panel y título de la hoja en el celular. */
  label: string;
  /** El botón: `trigger={(props) => <Button {...props}>Ver</Button>}`. */
  trigger: (props: PopoverTriggerProps) => ReactNode;
  /** El contenido; recibe cómo cerrarlo. */
  children: (close: () => void) => ReactNode;
  side?: Side;
  align?: Align;
};

/**
 * Un panel chico al lado de su botón; en el celular, una hoja. No bloquea lo de atrás:
 * Escape, tocar afuera o salir con el Tab lo cierran.
 */
export function Popover({ label, trigger, children, side, align }: PopoverProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const anchor = useMemo(() => anchorTo(button), []);
  const close = () => setOpen(false);
  return (
    <>
      {trigger({
        ref: button,
        "aria-haspopup": "dialog",
        "aria-expanded": open,
        "aria-controls": open ? id : undefined,
        onClick: () => setOpen((o) => !o),
      })}
      <Anchored
        kind="panel"
        open={open}
        onClose={close}
        anchor={anchor}
        title={label}
        side={side}
        align={align}
        id={id}
        className="y-popover"
      >
        {children(close)}
      </Anchored>
    </>
  );
}
