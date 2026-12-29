"use client";

import { SignupRequestSchema } from "@ynara/shared-schemas";
import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { Field, type FieldProps, joinIds, useMergedRef } from "./Field";
import { KitIcon } from "./KitIcon";

export type PasswordRequirement = { label: string; met: (value: string) => boolean };

/** El largo sale del contrato (`SignupRequestSchema`), espejo de `PASSWORD_MIN_LENGTH`. */
const MIN_LENGTH = SignupRequestSchema.shape.password.minLength ?? 0;

/**
 * Lo que se le pide a una contraseña nueva y se puede saber mientras se escribe. Que no sea
 * una muy común ni lleve el mail lo mira el backend y vuelve como error del campo.
 */
export const PASSWORD_REQUIREMENTS: readonly PasswordRequirement[] = [
  { label: `Al menos ${MIN_LENGTH} caracteres`, met: (v) => [...v].length >= MIN_LENGTH },
  { label: "Una letra", met: (v) => /\p{L}/u.test(v) },
  { label: "Un número", met: (v) => /\d/.test(v) },
];

export type PasswordFieldProps = Pick<FieldProps, "label" | "hint" | "error" | "className"> &
  Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "type"> & {
    /**
     * Los requisitos, que se marcan mientras se escribe: `PASSWORD_REQUIREMENTS` en una
     * contraseña nueva. Sin ellos (entrar, repetirla) no se muestra nada.
     */
    requirements?: readonly PasswordRequirement[];
    ref?: Ref<HTMLInputElement>;
  };

/** Contraseña: ver y ocultar, requisitos a la vista y aviso de Bloq Mayús. */
export function PasswordField({
  label,
  hint,
  error,
  className,
  requirements,
  id,
  ref,
  onInput,
  onKeyDown,
  onKeyUp,
  onBlur,
  "aria-describedby": more,
  ...rest
}: PasswordFieldProps) {
  const listId = useId();
  const [inner, merged] = useMergedRef(ref);
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const [value, setValue] = useState("");
  // Sin dependencias a propósito: el valor puede vivir en React o en el DOM (React Hook Form).
  useEffect(() => setValue(inner.current?.value ?? ""));
  const readCaps = (event: KeyboardEvent) => setCaps(event.getModifierState("CapsLock"));
  const missing = requirements?.filter((r) => !r.met(value)).length ?? 0;

  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      className={className}
      // En el renglón de la etiqueta: aparece sin correr lo de abajo.
      aside={
        <span className="y-note" role="status">
          {caps ? "Bloq Mayús activado" : ""}
        </span>
      }
    >
      {(control) => (
        <>
          <div className="y-pass">
            <input
              {...rest}
              {...control}
              ref={merged}
              type={shown ? "text" : "password"}
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={joinIds(more, control["aria-describedby"], requirements && listId)}
              className="y-input"
              onInput={(event) => {
                setValue(event.currentTarget.value);
                onInput?.(event);
              }}
              onKeyDown={(event) => {
                readCaps(event);
                onKeyDown?.(event);
              }}
              onKeyUp={(event) => {
                readCaps(event);
                onKeyUp?.(event);
              }}
              onBlur={(event) => {
                setCaps(false);
                onBlur?.(event);
              }}
            />
            <button
              type="button"
              className="y-icon-btn"
              aria-label={shown ? "Ocultar la contraseña" : "Mostrar la contraseña"}
              aria-controls={control.id}
              onClick={() => {
                setShown((s) => !s);
                inner.current?.focus();
              }}
            >
              <KitIcon name={shown ? "ojono" : "ojo"} />
            </button>
          </div>
          {requirements ? (
            <>
              <ul id={listId} className="y-pass-reqs">
                {requirements.map((r) => {
                  const met = r.met(value);
                  return (
                    <li key={r.label} className={met ? "is-met" : undefined}>
                      <span className={cn("y-check", met && "is-on")} aria-hidden>
                        <KitIcon name="check" size={12} strokeWidth={2} />
                      </span>
                      {r.label}
                      <span className="sr-only">{met ? ", listo" : ", falta"}</span>
                    </li>
                  );
                })}
              </ul>
              <span className="sr-only" role="status">
                {value && missing === 0 ? "La contraseña cumple con todo." : ""}
              </span>
            </>
          ) : null}
        </>
      )}
    </Field>
  );
}
