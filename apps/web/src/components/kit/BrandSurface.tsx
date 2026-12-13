import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Waves } from "./Textures";

type Props<T extends ElementType> = {
  /** Elemento a renderizar. Default `div`. */
  as?: T;
  /**
   * Ondas blancas muy suaves, del lado opuesto al texto y desvanecidas hacia él
   * (DESIGN.md v6 §2.8: ninguna onda pasa por debajo del texto). `"end"` con el
   * texto a la izquierda, `"start"` con el texto a la derecha. Default: sin ondas.
   */
  waves?: false | "start" | "end";
  className?: string;
  children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<T>, "as" | "className" | "children">;

/**
 * Superficie de marca (DESIGN.md v6): el tinte del modo en gradiente
 * (`--grad-brand`), letras blancas con AA medido y, si se piden, las ondas del
 * territorio en blanco (de un solo lado, nunca bajo el texto). Cambia de tinte con un fundido al cambiar de modo. Adentro, `.y-muted`,
 * `.y-note`, `.y-row-sub`, `small` y `time` pasan a `--on-brand-soft`; un
 * `.y-btn-primary` va en blanco y el foco, en anillo blanco. Radio `--r-brand`.
 */
export function BrandSurface<T extends ElementType = "div">({
  as,
  waves = false,
  className,
  children,
  ...rest
}: Props<T>) {
  const Tag: ElementType = as ?? "div";
  return (
    <Tag className={cn("y-brand-surface", className)} {...rest}>
      {waves ? <Waves tone="luz" side={waves} /> : null}
      {children}
    </Tag>
  );
}
