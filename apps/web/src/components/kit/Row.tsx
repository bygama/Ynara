"use client";

import Link from "next/link";
import { Children, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { KitIcon } from "./KitIcon";

export type RowProps = {
  title: ReactNode;
  sub?: ReactNode;
  /** Antes del título: un ícono, el diamante del modo. */
  leading?: ReactNode;
  /** Después del título, adentro de la misma zona de toque: la hora, una flecha. */
  trailing?: ReactNode;
  /** Botones aparte, al lado: van afuera de la fila porque un botón no puede ir en otro. */
  actions?: ReactNode;
  /** El título en varios renglones en vez de cortarse. */
  wrap?: boolean;
  className?: string;
} & (
  | {
      href: string;
      onClick?: () => void;
      current?: boolean;
      checked?: undefined;
      disabled?: undefined;
    }
  | {
      onClick: () => void;
      /** Con esto la fila es una casilla: lleva el tilde adelante. */
      checked?: boolean;
      disabled?: boolean;
      href?: undefined;
      current?: undefined;
    }
  | {
      href?: undefined;
      onClick?: undefined;
      checked?: undefined;
      disabled?: undefined;
      current?: undefined;
    }
);

/** Una fila (`.y-row`): enlace con `href`, botón con `onClick`, dato quieto sin ninguno. */
export function Row({
  title,
  sub,
  leading,
  trailing,
  actions,
  wrap,
  className,
  href,
  onClick,
  current,
  checked,
  disabled,
}: RowProps) {
  const look = cn("y-row", wrap && "is-wrap", !actions && className);
  const body = (
    <>
      {checked === undefined ? null : (
        <span className="y-check" aria-hidden>
          <KitIcon name="check" size={12} strokeWidth={2} />
        </span>
      )}
      {leading}
      <span className="y-row-main">
        <span className="y-row-title">{title}</span>
        {sub ? <span className="y-row-sub">{sub}</span> : null}
      </span>
      {trailing}
    </>
  );
  const row =
    href !== undefined ? (
      <Link
        href={href}
        className={look}
        onClick={onClick}
        aria-current={current ? "page" : undefined}
      >
        {body}
      </Link>
    ) : onClick ? (
      <button
        type="button"
        className={look}
        {...(checked === undefined ? {} : { role: "checkbox", "aria-checked": checked })}
        disabled={disabled}
        onClick={onClick}
      >
        {body}
      </button>
    ) : (
      <div className={look}>{body}</div>
    );
  return actions ? (
    <div className={cn("y-row-line", className)}>
      {row}
      {actions}
    </div>
  ) : (
    row
  );
}

export type RowListProps = {
  /** Nombre de la lista, si no lo dice un título con `aria-labelledby`. */
  label?: string;
  "aria-labelledby"?: string;
  className?: string;
  children: ReactNode;
};

/** Filas en una lista: el lector de pantalla dice cuántas son. */
export function RowList({ label, className, children, ...ids }: RowListProps) {
  return (
    <ul aria-label={label} {...ids} className={cn("y-rows", className)}>
      {Children.map(children, (child) => (child == null ? null : <li>{child}</li>))}
    </ul>
  );
}
