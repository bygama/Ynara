import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

type Variant = "default" | "interactive";

type Props = HTMLAttributes<HTMLDivElement> & {
  variant?: Variant;
  children: ReactNode;
};

// Elevación declarada una vez: sombra (escalón 2), sin borde (DESIGN.md §4).
const BASE = "bg-[var(--color-bg)] rounded-[var(--radius-lg)] p-6";

const VARIANTS: Record<Variant, string> = {
  default: "elev-2",
  // Responde al tacto: sube 1 px y suma un escalón de sombra (`.lift`).
  interactive: "lift cursor-pointer",
};

export function Card({ variant = "default", children, className, ...rest }: Props) {
  return (
    <div className={cn(BASE, VARIANTS[variant], className)} {...rest}>
      {children}
    </div>
  );
}
