"use client";

import { type ReactNode, useId } from "react";

/**
 * Piezas chicas de «Vos» en el diseño nuevo (demo `views.js → setRow`, `toggle`,
 * `block`): un grupo con título, una fila de ajuste con rótulo y bajada, y el
 * interruptor del kit. Los ids enlazan cada control con su rótulo y su bajada.
 */

export function VosGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="y-section y-vos-group" aria-labelledby={id}>
      <h2 id={id} className="y-section-title">
        {title}
      </h2>
      <div className="y-rows">{children}</div>
    </section>
  );
}

type RowProps = {
  title: string;
  sub?: ReactNode;
  /** El control, que recibe los ids de rótulo y bajada para enlazarse. */
  control?: (ids: { label: string; hint: string | undefined }) => ReactNode;
};

export function VosRow({ title, sub, control }: RowProps) {
  const id = useId();
  const label = `${id}-t`;
  const hint = sub ? `${id}-s` : undefined;
  return (
    <div className="y-row y-vos-set">
      <div className="y-row-main">
        <span id={label} className="y-row-title">
          {title}
        </span>
        {sub ? (
          <span id={hint} className="y-row-sub">
            {sub}
          </span>
        ) : null}
      </div>
      {control?.({ label, hint })}
    </div>
  );
}

type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
};

/** Interruptor del kit (`.y-switch`): un botón con `role="switch"`. */
export function VosSwitch({ checked, onChange, labelledBy, describedBy, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      className="y-switch"
      onClick={() => onChange(!checked)}
    />
  );
}
