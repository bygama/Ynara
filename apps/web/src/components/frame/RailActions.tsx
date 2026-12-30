"use client";

import Link from "next/link";
import { KitIcon, type KitIconName } from "@/components/kit/KitIcon";
import { FrameSlot } from "./FrameSlot";

export type RailAction = {
  id: string;
  /** El nombre del acceso: lo lee el lector y aparece al pasar el puntero. */
  label: string;
  icon: KitIconName;
  /** El atajo de teclado, escrito como se ve: «Ctrl Shift X». */
  shortcut?: string;
} & (
  | {
      /** Un lugar: se dibuja como enlace. */
      href: string;
      /** Ya estás ahí (`aria-current="page"`): por ejemplo, el chat vacío y «Nueva charla». */
      current?: boolean;
    }
  | {
      onClick: () => void;
      /** Abre una hoja: lo anuncia (`aria-haspopup="dialog"`). */
      dialog?: boolean;
    }
);

/**
 * La etiqueta de un control del riel (secciones, lupa, Vos y accesos): aparece a
 * la derecha del ícono, sobre el canal, con el puntero encima (un fundido) o con
 * el foco del teclado (sin animar). Es solo para la vista: el nombre ya está en
 * el `aria-label` del control, y por eso el riel no lleva `title` (serían dos).
 */
export function RailTip({ children, shortcut }: { children: string; shortcut?: string }) {
  return (
    <span className="y-rail-tip" aria-hidden>
      {children}
      {shortcut ? <kbd className="y-kbd">{shortcut}</kbd> : null}
    </span>
  );
}

/**
 * Los accesos de la sección en el riel (desde 900 px, con alto para la píldora):
 * uno o dos verbos propios de la pantalla, como «Nueva charla» y
 * «Charlas» en el Chat. Dos como mucho: con tres, a 640 px de alto y con
 * la lupa en el riel (900–1319 px), el grupo pisa el avatar. Es un `FrameSlot`:
 * cada acceso corre con el estado de la pantalla que lo declara (su hoja, su
 * campo), aunque se dibuje en el riel. El nombre se ve en su etiqueta (`RailTip`).
 * Nada vive solo acá: debajo de 900 px, o con poco alto, la pantalla los tiene
 * en su lugar de siempre.
 *
 * ```tsx
 * <RailActions actions={[{ id: "evento", label: "Nuevo evento", icon: "nuevo", onClick: byHand }]} />
 * ```
 */
export function RailActions({ actions }: { actions: readonly RailAction[] }) {
  return (
    <FrameSlot name="rail">
      {actions.map((action) =>
        "href" in action ? (
          <Link
            key={action.id}
            href={action.href}
            className="y-rail-act y-press"
            aria-label={action.label}
            aria-current={action.current ? "page" : undefined}
          >
            <KitIcon name={action.icon} size={22} />
            <RailTip shortcut={action.shortcut}>{action.label}</RailTip>
          </Link>
        ) : (
          <button
            key={action.id}
            type="button"
            className="y-rail-act y-press"
            aria-label={action.label}
            aria-haspopup={action.dialog ? "dialog" : undefined}
            onClick={action.onClick}
          >
            <KitIcon name={action.icon} size={22} />
            <RailTip shortcut={action.shortcut}>{action.label}</RailTip>
          </button>
        ),
      )}
    </FrameSlot>
  );
}
