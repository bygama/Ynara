"use client";

import { type ReactNode, type Ref, useId } from "react";

/**
 * Piezas chicas de «Vos» en el diseño nuevo (demo `views.js → setRow`, `toggle`,
 * `block`): un grupo con título, una fila de ajuste con rótulo y bajada, y el
 * interruptor del kit. Los ids enlazan cada control con su rótulo y su bajada.
 */

export function VosGroup({
  title,
  anchor,
  children,
}: {
  title: string;
  /** El `id` de la sección, para llegar con un enlace (`/tu#avisos`). */
  anchor?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section id={anchor} className="y-section y-vos-group" aria-labelledby={id}>
      <h2 id={id} className="y-section-title">
        {title}
      </h2>
      <div className="y-rows">{children}</div>
    </section>
  );
}

type RowProps = {
  /** El rótulo, que puede llevar una marca al lado (el diamante de Premium). */
  title: ReactNode;
  sub?: ReactNode;
  /** El control, que recibe los ids de rótulo y bajada para enlazarse. */
  control?: (ids: { label: string; hint: string | undefined }) => ReactNode;
  /**
   * Para llevar el foco a la fila cuando su control desaparece (queda enfocable por
   * código, no con Tab).
   */
  rowRef?: Ref<HTMLDivElement>;
  /** La bajada cambia con lo que pasa: se anuncia sin interrumpir. */
  liveSub?: boolean;
  /** Una acción secundaria debajo de la bajada (el control queda a la derecha, solo). */
  after?: ReactNode;
};

export function VosRow({ title, sub, control, rowRef, liveSub, after }: RowProps) {
  const id = useId();
  const label = `${id}-t`;
  const hint = sub ? `${id}-s` : undefined;
  // Enfocable por código (no con Tab): se anuncia como un grupo con su rótulo y su bajada.
  const focusable = rowRef
    ? { role: "group", tabIndex: -1, "aria-labelledby": label, "aria-describedby": hint }
    : {};
  return (
    <div ref={rowRef} {...focusable} className="y-row y-vos-set">
      <div className="y-row-main">
        <span id={label} className="y-row-title">
          {title}
        </span>
        {sub ? (
          <span id={hint} className="y-row-sub" aria-live={liveSub ? "polite" : undefined}>
            {sub}
          </span>
        ) : null}
        {after}
      </div>
      {control?.({ label, hint })}
    </div>
  );
}

/** «Premium» con su diamante violeta, la marca del plan. */
export function PremiumName() {
  return (
    <>
      Premium
      <span className="y-dot y-vos-premium-dot" aria-hidden />
    </>
  );
}

type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
  /**
   * Ocupado: no responde, pero sigue en el orden del foco (`aria-disabled`). Con
   * `disabled` el foco se perdería mientras espera.
   */
  busy?: boolean;
};

/** Interruptor del kit (`.y-switch`): un botón con `role="switch"`. */
export function VosSwitch({
  checked,
  onChange,
  labelledBy,
  describedBy,
  disabled,
  busy,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-disabled={busy || undefined}
      disabled={disabled}
      className="y-switch"
      onClick={() => {
        if (!busy) onChange(!checked);
      }}
    />
  );
}
