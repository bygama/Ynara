import Link from "next/link";
import { cn } from "@/lib/cn";
import type { StatusIssue, StatusNode } from "../status";

type Props = {
  issues: readonly StatusIssue[];
  nodes: readonly StatusNode[];
  /** Lo que se dice cuando no hay nada para mirar. */
  calm: string;
  /** Lo que no se pudo ver. Se dice aunque haya otra cosa más urgente. */
  missing: string | null;
};

/**
 * La tarjeta de marca del Inicio: lo más urgente con su salida y el hilo, que une las
 * piezas de Ynara. Donde una falla, el nodo queda hueco y el hilo se corta.
 */
export function HomeStatus({ issues, nodes, calm, missing }: Props) {
  const [main, ...rest] = issues;
  return (
    <section
      aria-label="Estado de Ynara"
      className="surface-brand flex min-w-0 flex-col gap-2 rounded-[var(--radius-lg)] p-6 shadow-lifted"
    >
      <h2 className="text-subtitle">{main?.title ?? "Todas las piezas responden"}</h2>
      <p className="max-w-[46ch] opacity-90">{main?.body ?? calm}</p>
      {main ? (
        <Link
          href={main.href}
          className="text-button mt-2 inline-flex h-11 items-center self-start rounded-[var(--radius-pill)] bg-[var(--color-on-dark)] px-6 text-[var(--color-blue-flat)] transition-opacity duration-[var(--duration-fast)] hover:opacity-90"
        >
          {main.action}
        </Link>
      ) : null}
      {rest.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1">
          {rest.map((issue) => (
            <li key={issue.id}>
              <Link href={issue.href} className="underline underline-offset-4">
                {issue.title}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {main && missing ? <p className="text-body-sm mt-2 opacity-90">{missing}</p> : null}

      <ul className="text-body-sm mt-6 flex flex-col gap-4 tabular-nums sm:flex-row sm:gap-0">
        {nodes.map((node, i) => {
          const broken = node.state === "bad" || nodes[i + 1]?.state === "bad";
          return (
            <li
              key={node.id}
              className="relative flex justify-between gap-4 pl-7 sm:flex-1 sm:flex-col sm:justify-start sm:gap-0 sm:pl-0 sm:pr-3 sm:pt-6"
            >
              <span
                aria-hidden
                className={cn(
                  "absolute left-0 top-1 z-[var(--z-base)] h-3 w-3 rounded-full border-2 border-[var(--color-on-dark)] sm:top-0.5",
                  node.state === "ok" && "bg-[var(--color-on-dark)]",
                )}
              />
              {i < nodes.length - 1 ? (
                <span
                  aria-hidden
                  className={cn(
                    "absolute bottom-[-1.25rem] left-[5px] top-4 border-l-2 border-[var(--color-on-dark)] opacity-60 sm:bottom-auto sm:left-3 sm:right-0 sm:top-[7px] sm:border-l-0 sm:border-t-2",
                    broken && "border-dashed",
                  )}
                />
              ) : null}
              <span className={cn(node.state === "bad" && "font-semibold")}>{node.label}</span>
              <span className="opacity-90">{node.detail}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
