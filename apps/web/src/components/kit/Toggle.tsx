"use client";

import { type InputHTMLAttributes, type ReactNode, type Ref, useId } from "react";
import { cn } from "@/lib/cn";
import { joinIds } from "./Field";
import { KitIcon } from "./KitIcon";

export type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Nombre, si no hay un rótulo a la vista al que apuntar con `aria-labelledby`. */
  label?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  id?: string;
  disabled?: boolean;
  /** Ocupado: no responde, pero conserva el foco (con `disabled` se perdería). */
  busy?: boolean;
  className?: string;
};

/** Interruptor (`.y-switch`): cambia en el momento, sin «Guardar». */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  busy,
  className,
  ...ids
}: SwitchProps) {
  return (
    <button
      {...ids}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={busy || undefined}
      disabled={disabled}
      className={cn("y-switch", className)}
      onClick={() => {
        if (!busy) onChange(!checked);
      }}
    />
  );
}

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className"> & {
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
  ref?: Ref<HTMLInputElement>;
};

/**
 * Casilla y opción: un `<input>` de verdad (teclado, formularios, React Hook Form) dibujado
 * como la marca del kit, así el foco y el estado son los suyos.
 */
function Native({
  kind,
  label,
  hint,
  className,
  ref,
  "aria-describedby": more,
  ...rest
}: NativeProps & { kind: "checkbox" | "radio" }) {
  const hintId = useId();
  return (
    <label className={cn("y-tick", className)}>
      <span className="y-tick-box">
        <input
          {...rest}
          ref={ref}
          type={kind}
          aria-describedby={joinIds(more, hint ? hintId : undefined)}
        />
        {kind === "checkbox" ? <KitIcon name="check" size={14} strokeWidth={2} /> : <i />}
      </span>
      <span className="y-tick-text">
        {label}
        {hint ? (
          // Adentro del <label> para que tocarla también marque; se lee como descripción.
          <span id={hintId} className="y-row-sub" aria-hidden>
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}

export type CheckboxProps = NativeProps;
export function Checkbox(props: CheckboxProps) {
  return <Native kind="checkbox" {...props} />;
}

export type RadioProps = NativeProps;
export function Radio(props: RadioProps) {
  return <Native kind="radio" {...props} />;
}

export type RadioGroupProps<V extends string> = {
  label?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  options: readonly { value: V; label: ReactNode; hint?: ReactNode; disabled?: boolean }[];
  value: V | null;
  onChange: (value: V) => void;
  className?: string;
};

/** Opciones excluyentes una debajo de la otra, para cuando cada una necesita su explicación. */
export function RadioGroup<V extends string>({
  label,
  options,
  value,
  onChange,
  className,
  ...ids
}: RadioGroupProps<V>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} {...ids} className={cn("y-ticks", className)}>
      {options.map((o) => (
        <Radio
          key={o.value}
          name={name}
          value={o.value}
          label={o.label}
          hint={o.hint}
          disabled={o.disabled}
          checked={o.value === value}
          onChange={() => onChange(o.value)}
        />
      ))}
    </div>
  );
}
