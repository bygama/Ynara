"use client";

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { appear, motion } from "./micro";

type Entry<T> = { key: string; item: T; leaving: boolean };

/** Lo que hay ahora, más lo que se está yendo en el lugar donde estaba. */
function merge<T>(before: readonly Entry<T>[], now: readonly Entry<T>[]): Entry<T>[] {
  const keys = new Set(now.map((e) => e.key));
  const out = [...now];
  before.forEach((e, i) => {
    if (keys.has(e.key)) return;
    const prev = before[i - 1]?.key;
    out.splice(out.findIndex((o) => o.key === prev) + 1, 0, { ...e, leaving: true });
  });
  return out;
}

export type AnimatedListProps<T> = {
  items: readonly T[];
  itemKey: (item: T) => string;
  /** Nombre de la lista, si no lo dice un título con `aria-labelledby`. */
  label?: string;
  "aria-labelledby"?: string;
  className?: string;
  children: (item: T) => ReactNode;
};

/**
 * Una lista donde lo nuevo aparece, lo que se saca se desvanece y el resto se acomoda. Al
 * abrir no anima nada, y con menos movimiento cambia de una. Si se saca la fila que tenía
 * el foco, pasa a la que quedó en su lugar.
 */
export function AnimatedList<T>({
  items,
  itemKey,
  label,
  className,
  children,
  ...ids
}: AnimatedListProps<T>) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLUListElement>(null);
  const [seen, setSeen] = useState(items);
  const [entries, setEntries] = useState<Entry<T>[]>(() =>
    items.map((item) => ({ key: itemKey(item), item, leaving: false })),
  );
  if (seen !== items) {
    setSeen(items);
    const now = items.map((item) => ({ key: itemKey(item), item, leaving: false }));
    setEntries(reduced ? now : merge(entries, now));
  }

  const order = entries.map((e) => `${e.leaving ? "-" : "+"}${e.key}`).join("\n");
  const focused = useRef<string | null>(null);
  const before = useRef<{ order: string; tops: Map<string, number> } | null>(null);
  // Solo cuando cambia el orden; `entries` y `reduced` son los de ese mismo dibujo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: ver arriba.
  useLayoutEffect(() => {
    const rows = [...(ref.current?.children ?? [])] as HTMLElement[];
    const tops = new Map(entries.map((e, i) => [e.key, rows[i]?.offsetTop ?? 0]));
    const last = before.current;
    before.current = { order, tops };
    if (!last || last.order === order) return;

    const lost = focused.current;
    if (lost !== null && !entries.some((e) => e.key === lost && !e.leaving)) {
      focused.current = null;
      const keys = [...last.tops.keys()];
      const from = keys.indexOf(lost);
      const alive = (key: string) => entries.find((e) => e.key === key && !e.leaving);
      const to = keys.slice(from + 1).find(alive) ?? keys.slice(0, from).reverse().find(alive);
      const row = rows[entries.findIndex((e) => e.key === to)];
      row
        ?.querySelector<HTMLElement>("a[href], button:enabled, input:enabled, [tabindex='0']")
        ?.focus({ preventScroll: true });
    }
    if (reduced) return;
    entries.forEach((e, i) => {
      const row = rows[i];
      const was = last.tops.get(e.key);
      if (!row) return;
      if (was === undefined) {
        appear(row, { reduced });
        return;
      }
      const shift = was - row.offsetTop;
      if (!shift || typeof row.animate !== "function") return;
      // Se suman: si cambia otra vez antes de llegar, sigue desde donde está.
      row.animate([{ transform: `translateY(${shift}px)` }, { transform: "translateY(0)" }], {
        ...motion("smooth"),
        composite: "add",
      });
    });
  }, [order]);

  const leaving = entries.some((e) => e.leaving);
  // biome-ignore lint/correctness/useExhaustiveDependencies: el reloj arranca de nuevo con cada cambio de orden.
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(
      () => setEntries((list) => list.filter((e) => !e.leaving)),
      motion("out").duration,
    );
    return () => window.clearTimeout(timer);
  }, [leaving, order]);

  return (
    <ul
      ref={ref}
      aria-label={label}
      {...ids}
      className={cn("y-rows y-moving", className)}
      onBlur={() => {
        focused.current = null;
      }}
    >
      {entries.map((e) => (
        <li
          key={e.key}
          inert={e.leaving}
          className={e.leaving ? "is-leaving" : undefined}
          onFocus={() => {
            focused.current = e.key;
          }}
        >
          {children(e.item)}
        </li>
      ))}
    </ul>
  );
}

export type AnimatedNumberProps = {
  value: number;
  /** Cómo se escribe: `(n) => `${n} de 30``. */
  format?: (value: number) => string;
  /**
   * Que el lector de pantalla lo diga al cambiar. Solo si cambia por algo que hizo la
   * persona: una cuenta regresiva hablaría sin parar.
   */
  announce?: boolean;
  className?: string;
};

/** Un número que, al cambiar, entra desde abajo si sube y desde arriba si baja. */
export function AnimatedNumber({
  value,
  format = String,
  announce,
  className,
}: AnimatedNumberProps) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    const from = last.current;
    last.current = value;
    const el = ref.current;
    if (from === value || reduced || typeof el?.animate !== "function") return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], motion("out"));
    el.animate(
      [{ translate: `0 ${value > from ? "40%" : "-40%"}` }, { translate: "0 0" }],
      motion("snappy"),
    );
  }, [value, reduced]);
  return (
    <span
      className={cn("y-num y-tnum", className)}
      {...(announce ? { role: "status", "aria-live": "polite" as const } : {})}
    >
      <span ref={ref}>{format(value)}</span>
    </span>
  );
}
