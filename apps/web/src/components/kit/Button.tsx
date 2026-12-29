"use client";

import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentProps, ReactNode, Ref } from "react";
import { cn } from "@/lib/cn";
import { KitIcon, type KitIconName } from "./KitIcon";
import { YnaraDiamond } from "./YnaraDiamond";

export type ButtonVariant = "primary" | "ghost" | "quiet" | "danger";
export type ButtonState = "idle" | "loading" | "done";

type Look = {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  /** Ícono antes del rótulo. */
  icon?: KitIconName;
  children: ReactNode;
};

export type ButtonProps = Look &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    /**
     * Qué está pasando con lo que hace el botón. Cargando y listo no responden (ni al clic
     * ni al Enter del formulario) pero conservan el foco: volvé a `idle` para usarlo de
     * nuevo. No cambia de ancho.
     */
    state?: ButtonState;
    /** Lo que oye un lector de pantalla mientras carga y cuando termina. */
    loadingText?: string;
    doneText?: string;
    ref?: Ref<HTMLButtonElement>;
  };

const look = (variant: ButtonVariant, size: "md" | "sm") =>
  cn("y-btn", `y-btn-${variant}`, size === "sm" && "y-btn-sm");

/**
 * Botón del kit (`.y-btn`). `type="button"` salvo que se pida otro: adentro de un
 * formulario no lo manda sin querer.
 */
export function Button({
  variant = "ghost",
  size = "md",
  icon,
  state,
  loadingText = "Un momento…",
  doneText = "Listo.",
  type = "button",
  className,
  onClick,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const loading = state === "loading";
  const busy = loading || state === "done";
  return (
    <>
      <button
        {...rest}
        ref={ref}
        type={type}
        className={cn(look(variant, size), busy && "is-busy", className)}
        aria-disabled={busy || rest["aria-disabled"]}
        aria-busy={loading || undefined}
        onClick={(event) => {
          // También frena el envío: el Enter de un campo llega como un clic en este botón.
          if (busy) {
            event.preventDefault();
            return;
          }
          onClick?.(event);
        }}
      >
        {/* El rótulo queda en su lugar, sin verse: sostiene el ancho y el nombre. */}
        <span className="y-btn-label">
          {icon ? <KitIcon name={icon} size={size === "sm" ? 16 : 18} /> : null}
          {children}
        </span>
        {busy ? (
          <span className="y-btn-state" aria-hidden>
            {loading ? (
              <YnaraDiamond size={28} state="thinking" />
            ) : (
              <KitIcon name="check" size={18} strokeWidth={2} className="y-icon-in" />
            )}
          </span>
        ) : null}
      </button>
      {/* Afuera del botón: adentro, un lector no anuncia los cambios. */}
      {state ? (
        <span className="sr-only" role="status">
          {loading ? loadingText : state === "done" ? doneText : ""}
        </span>
      ) : null}
    </>
  );
}

export type ButtonLinkProps = Look & Omit<ComponentProps<typeof Link>, "children">;

/** Un enlace con el aspecto de un botón. */
export function ButtonLink({
  variant = "ghost",
  size = "md",
  icon,
  className,
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link {...rest} className={cn(look(variant, size), className)}>
      {icon ? <KitIcon name={icon} size={size === "sm" ? 16 : 18} /> : null}
      {children}
    </Link>
  );
}
