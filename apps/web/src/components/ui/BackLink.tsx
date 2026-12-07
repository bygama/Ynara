import { Icon } from "@ynara/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

type Props = {
  /** La pantalla de la que cuelga esta. */
  href: string;
  /** Nombre de esa pantalla («Memoria», «Vos»). */
  children: ReactNode;
  className?: string;
};

/**
 * Enlace para volver a la pantalla de la que cuelga esta: flecha y nombre del
 * destino. En el celular mide 44 px de alto para el dedo; en la compu queda del
 * alto del texto.
 */
export function BackLink({ href, children, className }: Props) {
  return (
    <Link
      href={href}
      className={cn(
        "-ml-2 inline-flex min-h-11 w-fit items-center gap-1 rounded-[var(--radius-md)] px-2 py-1.5 text-button text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--color-ink)] lg:min-h-0",
        className,
      )}
    >
      <Icon name="atras" size={20} />
      {children}
    </Link>
  );
}
