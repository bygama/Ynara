"use client";

import {
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { nudge } from "./micro";

/** Lo que un control necesita para quedar enlazado con su etiqueta, su ayuda y su error. */
export type FieldControl = {
  id: string;
  "aria-labelledby": string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
};

export type FieldProps = {
  label: ReactNode;
  /** Ayuda corta debajo del campo. Con error, el error ocupa su lugar. */
  hint?: ReactNode;
  error?: string | null;
  /** Va al final del renglón de la etiqueta (el contador), para no mover lo de abajo. */
  aside?: ReactNode;
  /** El control es un grupo (chips, opciones): el nombre va solo por `aria-labelledby`. */
  group?: boolean;
  id?: string;
  className?: string;
  children: (control: FieldControl) => ReactNode;
};

/**
 * Un campo del kit (`.y-field`): etiqueta, ayuda y error ya conectados. El control se
 * recibe por función: `<Field label="Dónde">{(c) => <Select {...c} … />}</Field>`. Para
 * texto alcanza con `Input` y `Textarea`, que ya lo traen.
 */
export function Field({
  label,
  hint,
  error,
  aside,
  group = false,
  id: givenId,
  className,
  children,
}: FieldProps) {
  const autoId = useId();
  const id = givenId ?? autoId;
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = error ? errorId : hint ? hintId : undefined;
  const name = group ? (
    <span id={labelId} className="y-field-label">
      {label}
    </span>
  ) : (
    <label id={labelId} htmlFor={id} className="y-field-label">
      {label}
    </label>
  );
  return (
    <div data-invalid={error ? "" : undefined} className={cn("y-field", className)}>
      {aside ? (
        <div className="y-field-top">
          {name}
          {aside}
        </div>
      ) : (
        name
      )}
      {children({
        id,
        "aria-labelledby": labelId,
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : undefined,
      })}
      {error ? (
        <p id={errorId} className="y-field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="y-note">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Los ids de `aria-describedby` que haya, o nada. */
export const joinIds = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(" ") || undefined;

const lengthOf = (text: string) => [...text].length;
/** Desde cuántos caracteres de resto se le avisa a un lector de pantalla. */
const COUNT_WARN = 10;

/** Cuánto va escrito, leído del propio campo: sirve igual con el valor en React o en el DOM. */
function useCount(on: boolean, el: { current: HTMLInputElement | HTMLTextAreaElement | null }) {
  const [count, setCount] = useState(0);
  const read = useCallback(() => {
    if (on) setCount(lengthOf(el.current?.value ?? ""));
  }, [on, el]);
  // Sin dependencias a propósito: un `reset()` cambia el valor sin avisar.
  useEffect(read);
  return [count, read] as const;
}

function Counter({ count, max }: { count: number; max: number }) {
  const left = max - count;
  return (
    <>
      <span className={cn("y-note y-tnum", left < 0 && "y-field-over")} aria-hidden>
        {count} / {max}
      </span>
      <span className="sr-only" role="status">
        {left < 0
          ? `Te pasaste por ${-left}`
          : left <= COUNT_WARN
            ? `Te ${left === 1 ? "queda" : "quedan"} ${left}`
            : ""}
      </span>
    </>
  );
}

/** Une la ref de afuera (la de React Hook Form) con la propia. */
export function useMergedRef<T>(outer: Ref<T> | undefined) {
  const inner = useRef<T | null>(null);
  const merged = useCallback(
    (node: T | null) => {
      inner.current = node;
      if (typeof outer === "function") return outer(node);
      if (outer) outer.current = node;
      return undefined;
    },
    [outer],
  );
  return [inner, merged] as const;
}

type FieldLook = Pick<FieldProps, "label" | "hint" | "error" | "className"> & {
  /** Muestra cuánto va escrito de ese máximo. No corta: pasarse es un error que decís vos. */
  counter?: number;
};

export type InputProps = FieldLook &
  Omit<InputHTMLAttributes<HTMLInputElement>, "className"> & { ref?: Ref<HTMLInputElement> };

/** Campo de una línea. Con React Hook Form: `<Input label="Mail" error={…} {...register("mail")} />`. */
export function Input({
  label,
  hint,
  error,
  className,
  counter,
  id,
  ref,
  onInput,
  "aria-describedby": more,
  ...rest
}: InputProps) {
  const [inner, merged] = useMergedRef(ref);
  const [count, read] = useCount(counter !== undefined, inner);
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      className={className}
      aside={counter === undefined ? undefined : <Counter count={count} max={counter} />}
    >
      {(control) => (
        <input
          {...rest}
          {...control}
          ref={merged}
          aria-describedby={joinIds(more, control["aria-describedby"])}
          className="y-input"
          onInput={(event) => {
            read();
            onInput?.(event);
          }}
        />
      )}
    </Field>
  );
}

export type TextareaProps = FieldLook &
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> & {
    ref?: Ref<HTMLTextAreaElement>;
  };

/** Campo de varias líneas, con lo mismo que `Input`. */
export function Textarea({
  label,
  hint,
  error,
  className,
  counter,
  id,
  ref,
  rows = 4,
  onInput,
  "aria-describedby": more,
  ...rest
}: TextareaProps) {
  const [inner, merged] = useMergedRef(ref);
  const [count, read] = useCount(counter !== undefined, inner);
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      className={className}
      aside={counter === undefined ? undefined : <Counter count={count} max={counter} />}
    >
      {(control) => (
        <textarea
          {...rest}
          {...control}
          ref={merged}
          rows={rows}
          aria-describedby={joinIds(more, control["aria-describedby"])}
          className="y-textarea"
          onInput={(event) => {
            read();
            onInput?.(event);
          }}
        />
      )}
    </Field>
  );
}

/** Cuántos cuadros se espera a que el error aparezca en pantalla. */
const ERROR_FRAMES = 10;

/**
 * Después de un envío que no pasó: lleva el foco al primer campo con error y lo mueve
 * apenas. Con React Hook Form va en el segundo argumento de `handleSubmit` (con
 * `shouldFocusError: false`, para que no haya dos dueños del foco); en un formulario a
 * mano, después de poner los errores.
 */
export function focusFirstError(root: ParentNode | null, { reduced }: { reduced: boolean }): void {
  let frames = 0;
  const look = () => {
    const el = root?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-invalid] :is(button, input, select, textarea):not([tabindex="-1"])',
    );
    if (el) {
      el.focus();
      nudge(el.closest(".y-field") ?? el, { reduced });
    } else if (++frames < ERROR_FRAMES) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
