import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

type Props = {
  title: string;
  /** Una frase bajo el título: qué cuenta o qué deja afuera. */
  note?: ReactNode;
  link?: { href: string; label: string };
  children: ReactNode;
  className?: string;
};

/** Un bloque de pantalla: título, nota y contenido, apoyado en el fondo sin tarjeta. */
export function Block({ title, note, link, children, className }: Props) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-4", className)}>
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-subtitle text-[var(--color-ink-deep)]">{title}</h2>
          {link ? (
            <Link
              href={link.href}
              className="text-body-sm shrink-0 font-semibold text-[var(--color-accent)] underline-offset-4 hover:underline"
            >
              {link.label}
            </Link>
          ) : null}
        </div>
        {note ? (
          <p className="text-body-sm max-w-[var(--measure-prose)] text-[var(--color-ink-soft)]">
            {note}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** La cifra de un bloque con lo que hace falta para leerla. */
export function Figure({ value, children }: { value: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 tabular-nums">
      <p className="text-display text-[var(--color-ink-deep)]">{value}</p>
      {children ? <p className="text-body-sm text-[var(--color-ink-soft)]">{children}</p> : null}
    </div>
  );
}
