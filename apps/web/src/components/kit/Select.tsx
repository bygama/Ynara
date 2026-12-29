"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { Anchored, anchorTo, fold, useTypeAhead } from "./Floating";
import { KitIcon } from "./KitIcon";

export type SelectOption<V extends string> = {
  value: V;
  label: string;
  hint?: string;
  leading?: ReactNode;
  disabled?: boolean;
};

export type SelectProps<V extends string> = {
  /** Nombre de la lista y título de la hoja en el celular; también del control, si no hay `aria-labelledby`. */
  label: string;
  options: readonly SelectOption<V>[];
  value: V | null;
  onChange: (value: V) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  className?: string;
};

/** La lista abierta, con o sin búsqueda. Se monta al abrir: arranca siempre de cero. */
function Options<V extends string>({
  listId,
  label,
  options,
  value,
  search,
  onPick,
}: Pick<SelectProps<V>, "label" | "options" | "value"> & {
  listId: string;
  search: string | null;
  onPick: (value: V) => void;
}) {
  const [query, setQuery] = useState("");
  const typeAhead = useTypeAhead();
  const field = useRef<HTMLInputElement>(null);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const shown = options.filter((o) => {
    const text = fold(`${o.label} ${o.hint ?? ""}`);
    return words.every((w) => text.includes(w));
  });
  const usable = shown.filter((o) => !o.disabled);
  const [picked, setActive] = useState<V | null>(value);
  const active = usable.find((o) => o.value === picked) ?? usable[0];
  const activeId = active ? `${listId}-${options.indexOf(active)}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const at = active ? usable.indexOf(active) : -1;
    let to: SelectOption<V> | undefined;
    if (event.key === "ArrowDown") to = usable[Math.min(at + 1, usable.length - 1)];
    else if (event.key === "ArrowUp") to = usable[Math.max(at - 1, 0)];
    else if (event.key === "Enter" || (search === null && event.key === " ")) {
      event.preventDefault();
      if (active) onPick(active.value);
      return;
    } else if (search !== null) return;
    else if (event.key === "Home") to = usable[0];
    else if (event.key === "End") to = usable[usable.length - 1];
    else {
      const labels = usable.map((o) => o.label);
      to = usable[typeAhead(event.nativeEvent, labels, at)];
      if (!to) return;
    }
    event.preventDefault();
    if (to) setActive(to.value);
  };

  const box = (
    <div
      id={listId}
      role="listbox"
      aria-label={label}
      className="y-listbox"
      {...(search === null
        ? {
            tabIndex: 0,
            "aria-activedescendant": activeId,
            "data-autofocus": "",
            onKeyDown,
          }
        : { tabIndex: -1 })}
    >
      {shown.map((o) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: las teclas las maneja quien tiene el foco (la lista o la búsqueda).
        <div
          key={o.value}
          id={`${listId}-${options.indexOf(o)}`}
          role="option"
          tabIndex={-1}
          aria-selected={o.value === value}
          aria-disabled={o.disabled || undefined}
          className={cn("y-menuitem", o === active && "is-active")}
          onPointerMove={() => {
            if (!o.disabled) setActive(o.value);
          }}
          // Sin robar el foco: escribir y elegir con el puntero conviven.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!o.disabled) onPick(o.value);
          }}
        >
          {o.leading}
          <span className="y-menuitem-main">
            <span className="y-menuitem-label">{o.label}</span>{" "}
            {o.hint ? <span className="y-row-sub">{o.hint}</span> : null}
          </span>
          {o.value === value ? <KitIcon name="check" size={16} strokeWidth={2} /> : null}
        </div>
      ))}
    </div>
  );
  if (search === null) return box;
  return (
    <>
      <input
        ref={field}
        type="text"
        role="combobox"
        aria-label={search}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        spellCheck={false}
        placeholder={search}
        data-autofocus=""
        className="y-input y-listbox-find"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(null);
        }}
        onKeyDown={onKeyDown}
      />
      <span className="sr-only" role="status">
        {query ? (shown.length === 1 ? "1 opción" : `${shown.length} opciones`) : ""}
      </span>
      {box}
      {shown.length ? null : (
        <div className="y-empty y-listbox-empty">
          <b>No encontré eso.</b>
          <button
            type="button"
            className="y-link-btn"
            onClick={() => {
              setQuery("");
              field.current?.focus();
            }}
          >
            Ver todas las opciones
          </button>
        </div>
      )}
    </>
  );
}

function Picker<V extends string>({
  label,
  options,
  value,
  onChange,
  placeholder = "Elegí una opción",
  disabled,
  className,
  search,
  "aria-labelledby": labelledBy,
  ...ids
}: SelectProps<V> & { search: string | null }) {
  const id = useId();
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const anchor = useMemo(() => anchorTo(button), []);
  const chosen = options.find((o) => o.value === value);
  const close = () => setOpen(false);
  return (
    <>
      <button
        {...ids}
        ref={button}
        type="button"
        role="combobox"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-haspopup={search === null ? "listbox" : "dialog"}
        aria-expanded={open}
        aria-controls={open ? (search === null ? listId : id) : undefined}
        disabled={disabled}
        className={cn("y-input y-select", !chosen && "is-empty", className)}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {chosen?.leading}
        <span className="y-select-value">{chosen?.label ?? placeholder}</span>
        <KitIcon name="chevron" size={16} />
      </button>
      <Anchored
        // Con búsqueda hay más de una cosa adentro: el Tab la recorre.
        kind={search === null ? "menu" : "panel"}
        open={open}
        onClose={close}
        anchor={anchor}
        title={label}
        id={id}
        matchWidth
      >
        <Options
          listId={listId}
          label={label}
          options={options}
          value={value}
          search={search}
          onPick={(next) => {
            close();
            if (next !== value) onChange(next);
          }}
        />
      </Anchored>
    </>
  );
}

/** Desplegable del kit; en el celular, una hoja. Va adentro de un `Field`. */
export function Select<V extends string>(props: SelectProps<V>) {
  return <Picker {...props} search={null} />;
}

export type ComboboxProps<V extends string> = SelectProps<V> & {
  /** Qué dice la búsqueda: «Buscar una ciudad». */
  searchLabel?: string;
};

/** Desplegable con búsqueda (sin importar tildes ni mayúsculas), para listas largas. */
export function Combobox<V extends string>({ searchLabel = "Buscar", ...props }: ComboboxProps<V>) {
  return <Picker {...props} search={searchLabel} />;
}
