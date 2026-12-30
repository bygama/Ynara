"use client";

import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { KitIcon } from "./KitIcon";

export type DisclosureProps = {
  /** Lo que se toca para ver más: «Ver los pasos». */
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  /** Con esto la maneja quien la usa (con `onToggle`): abrirla sola para mostrar un error. */
  open?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
};

/** Mostrar y ocultar algo más. Lo de adentro queda montado: no se pierde lo escrito. */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  open: controlled,
  onToggle,
  className,
}: DisclosureProps) {
  const id = useId();
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  return (
    <div className={cn("y-more", className)}>
      <button
        type="button"
        className="y-more-btn y-press"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOwn(!open);
          onToggle?.(!open);
        }}
      >
        <KitIcon name="chevron" size={16} />
        <span>{summary}</span>
      </button>
      <div id={id} hidden={!open} className="y-more-body">
        {children}
      </div>
    </div>
  );
}

export type TabItem<V extends string> = { value: V; label: ReactNode; content: ReactNode };

export type TabsProps<V extends string> = {
  /** Nombre del grupo de pestañas. */
  label: string;
  tabs: readonly TabItem<V>[];
  value: V;
  onChange: (value: V) => void;
  className?: string;
};

/** Secciones de una misma pantalla, de a una. Una parada de Tab; las flechas cambian. */
export function Tabs<V extends string>({ label, tabs, value, onChange, className }: TabsProps<V>) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const index = Math.max(
    0,
    tabs.findIndex((t) => t.value === value),
  );
  const onKeyDown = (event: KeyboardEvent) => {
    const to =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    const next = tabs[to];
    if (!next) return;
    event.preventDefault();
    onChange(next.value);
    list.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };
  return (
    <div className={cn("y-tabs", className)}>
      <div ref={list} role="tablist" aria-label={label} className="y-tablist">
        {tabs.map((t, i) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === index}
            aria-controls={i === index ? `${id}-panel` : undefined}
            tabIndex={i === index ? 0 : -1}
            className="y-tab y-press"
            onClick={() => onChange(t.value)}
            onKeyDown={onKeyDown}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        key={tabs[index]?.value}
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-tab-${index}`}
        className="y-fade-in"
      >
        {tabs[index]?.content}
      </div>
    </div>
  );
}
