"use client";

import type { ReactNode, Ref } from "react";
import { Button as KitButton } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";

/*
 * El aspecto de los diálogos que comparten las dos versiones de Vos (borrar la cuenta y
 * borrar la memoria): el del kit con el diseño nuevo, el de siempre sin él. La lógica de
 * cada borrado es una sola y no sabe cuál de los dos se ve.
 */

type SheetProps = {
  /** Pide cerrar: quien la usa decide si deja (con el borrado en curso, no). */
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  children: ReactNode;
};

export function AccountSheet({ open, onClose, title, description, children }: SheetProps) {
  if (!FEATURES.newDesign) {
    return (
      <Sheet open={open} onClose={onClose} title={title} description={description}>
        <div className="flex flex-col gap-5">{children}</div>
      </Sheet>
    );
  }
  return (
    <DragSheet open={open} onClose={onClose} title={title} eyebrow={description}>
      {children}
    </DragSheet>
  );
}

/** Los renglones: lo que se lee, lo secundario y lo que salió mal. */
export function AccountText({
  tone = "body",
  className,
  ref,
  ...rest
}: {
  tone?: "body" | "soft" | "error";
  className?: string;
  role?: "alert" | "status";
  tabIndex?: number;
  ref?: Ref<HTMLParagraphElement>;
  children: ReactNode;
}) {
  const legacy = {
    body: "text-body text-[var(--color-ink)]",
    soft: "text-body-sm text-[var(--color-ink-soft)]",
    error: "text-body-sm text-[var(--color-error)]",
  }[tone];
  const kit = { body: undefined, soft: "y-muted", error: "y-field-error" }[tone];
  return <p {...rest} ref={ref} className={cn(FEATURES.newDesign ? kit : legacy, className)} />;
}

type ActionProps = {
  tone?: "danger" | "ghost";
  type?: "button" | "submit";
  /** Todavía no se puede (falta la confirmación, o hay un pedido en curso). */
  disabled?: boolean;
  /** Es la acción que está corriendo. */
  pending?: boolean;
  pendingText?: string;
  onClick?: () => void;
  "aria-label"?: string;
  children: string;
};

export function AccountAction({
  tone = "ghost",
  disabled = false,
  pending = false,
  pendingText,
  children,
  ...rest
}: ActionProps) {
  if (!FEATURES.newDesign) {
    return (
      <Button
        {...rest}
        variant={tone === "danger" ? "primary" : "ghost"}
        fullWidth
        disabled={disabled || pending}
        className={
          tone === "danger"
            ? "bg-[var(--color-error)] text-[var(--color-on-error)] hover:bg-[var(--color-error)] hover:opacity-90 active:bg-[var(--color-error)] disabled:hover:opacity-50"
            : undefined
        }
      >
        {pending ? pendingText : children}
      </Button>
    );
  }
  return (
    <KitButton
      {...rest}
      variant={tone}
      disabled={disabled}
      state={pendingText === undefined ? undefined : pending ? "loading" : "idle"}
      loadingText={pendingText}
    >
      {children}
    </KitButton>
  );
}

/** Las dos salidas al pie. La que confirma va primero en el DOM, como siempre. */
export function AccountActions({ children }: { children: ReactNode }) {
  return (
    <div className={FEATURES.newDesign ? "y-vos-acts" : "flex flex-col gap-3 sm:flex-row-reverse"}>
      {children}
    </div>
  );
}
