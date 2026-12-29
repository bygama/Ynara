"use client";

import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export type EmptyStateProps = {
  title: ReactNode;
  children?: ReactNode;
  /** Qué tocar para seguir: ninguna pantalla vacía queda sin una sugerencia. */
  action: ReactNode;
  className?: string;
};

/** Nada para mostrar (`.y-empty`): qué falta y una acción para empezar. */
export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div className={cn("y-empty", className)}>
      <b>{title}</b>
      {children ? <span>{children}</span> : null}
      <div className="y-empty-act">{action}</div>
    </div>
  );
}

export type LoadErrorProps = {
  /** Qué no se pudo traer: «No pude traer tu agenda.». */
  title: ReactNode;
  children?: ReactNode;
  /** Mientras la promesa no termina, el botón queda cargando. */
  onRetry: () => unknown;
  /** Se está reintentando (el `isFetching` de la consulta), si `onRetry` no devuelve promesa. */
  retrying?: boolean;
  className?: string;
};

/** Algo no cargó: qué pasó y «Reintentar». */
export function LoadError({
  title,
  children = "Fijate si tenés conexión y probá de nuevo.",
  onRetry,
  retrying = false,
  className,
}: LoadErrorProps) {
  const [waiting, setWaiting] = useState(false);
  return (
    <div className={cn("y-empty", className)}>
      {/* Solo el texto es la alerta: con el botón adentro se volvería a leer al reintentar. */}
      <div role="alert" className="y-empty-text">
        <b>{title}</b>
        {children ? <span>{children}</span> : null}
      </div>
      <div className="y-empty-act">
        <Button
          size="sm"
          state={waiting || retrying ? "loading" : "idle"}
          loadingText="Reintentando…"
          onClick={async () => {
            setWaiting(true);
            try {
              await onRetry();
            } catch {
              // El motivo lo muestra quien reintenta: este cartel sigue a la vista.
            } finally {
              setWaiting(false);
            }
          }}
        >
          Reintentar
        </Button>
      </div>
    </div>
  );
}

export type SkeletonProps = {
  /** La forma de lo que viene: filas, una ficha, un hilo del chat, el cuerpo de una hoja. */
  kind: "row" | "card" | "thread" | "sheet";
  count?: number;
  /** Lo que oye un lector de pantalla: «Trayendo tus pendientes…». */
  label: string;
  className?: string;
};

const DEFAULT_COUNT = { row: 3, card: 1, thread: 3, sheet: 1 } as const;

/** Lo que se ve mientras algo carga, con el alto de lo que va a llegar. */
export function Skeleton({ kind, count = DEFAULT_COUNT[kind], label, className }: SkeletonProps) {
  return (
    <div className={cn("y-skels", `is-${kind}`, className)} aria-busy="true">
      <span className="sr-only" role="status">
        {label}
      </span>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: son iguales y no se reordenan.
        <div key={i} className="y-skels-item" aria-hidden>
          {kind === "row" ? (
            <>
              <i className="y-skel is-dot" />
              <i className="y-skel y-skel-line" />
            </>
          ) : kind === "card" ? (
            <i className="y-skel y-skel-card" />
          ) : (
            <>
              <i className="y-skel y-skel-line" />
              <i className="y-skel y-skel-line" />
              <i className="y-skel y-skel-line" />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export type MeterProps = {
  label: ReactNode;
  value: number;
  max: number;
  /** Cómo se lee el valor: «12 de 30 mensajes». */
  valueText: string;
  /** Lo que se dibuja en lugar de `valueText` (un `AnimatedNumber`); se sigue leyendo aquel. */
  valueNode?: ReactNode;
  /** Algo para saber debajo: «Se renueva mañana.». */
  notice?: ReactNode;
  className?: string;
};

/** Cuánto va usado de un tope. El color de la barra es `--meter` (el acento si no se pone). */
export function Meter({ label, value, max, valueText, valueNode, notice, className }: MeterProps) {
  const id = useId();
  const now = max > 0 ? Math.max(0, Math.min(value, max)) : 0;
  const pct = max > 0 ? (now / max) * 100 : 0;
  const spoken = typeof notice === "string" ? `${valueText}. ${notice}` : valueText;
  return (
    <div className={cn("y-meter", className)}>
      <div className="y-meter-head">
        <span id={id}>{label}</span>
        <span className="y-tnum">{valueNode ?? valueText}</span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: la barra de <meter> no toma los mismos estilos en todos los navegadores. */}
      <div
        // react-doctor-disable-next-line react-doctor/prefer-tag-over-role
        role="meter"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={now}
        aria-valuetext={spoken}
        className="y-meter-bar"
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      {notice ? <p className="y-meter-notice">{notice}</p> : null}
    </div>
  );
}
