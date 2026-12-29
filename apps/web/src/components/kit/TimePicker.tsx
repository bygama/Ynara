"use client";

import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { ChipGroup } from "./Chip";
import {
  addDays,
  formatDuration,
  parseDuration,
  parseTime,
  sameDay,
  shortTime,
  timeOf,
  weekdayName,
} from "./dates";
import { Field, type FieldProps } from "./Field";
import { anchorTo, Floating } from "./Floating";

type FieldLook = Pick<FieldProps, "hint" | "error" | "className"> & { label: ReactNode };

/** De a 15 minutos. */
const SLOTS = Array.from(
  { length: 96 },
  (_, i) =>
    `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`,
);

export type TimePickerProps = FieldLook & {
  /** «HH:MM» en 24 h, o `null` si no hay hora o no se entendió lo escrito. */
  value: string | null;
  onChange: (time: string | null) => void;
  id?: string;
  disabled?: boolean;
};

/**
 * La hora: se escribe («9», «930», «21:15», «9 pm») o se elige de a 15 minutos. Lo escrito
 * se lee al salir del campo o con Enter.
 */
export function TimePicker({
  label,
  hint,
  error,
  className,
  value,
  onChange,
  id,
  disabled,
}: TimePickerProps) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const anchor = useMemo(() => anchorTo(input), []);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(value ? shortTime(value) : "");
  const [wrong, setWrong] = useState(false);
  const [active, setActive] = useState(-1);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    // `null` puede venir de algo que no se entendió: lo escrito queda para corregirlo.
    if (value) {
      setText(shortTime(value));
      setWrong(false);
    } else if (!wrong) setText("");
  }

  const near = parseTime(text);
  const nearest = near ? Number(near.slice(0, 2)) * 4 + Math.floor(Number(near.slice(3)) / 15) : 36;
  // La lista abre por la hora escrita; sin ninguna, a las 9.
  useEffect(() => {
    if (!open) return;
    document
      .getElementById(`${listId}-${active < 0 ? nearest : active}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, nearest, listId]);

  const commit = (written: string) => {
    const time = parseTime(written);
    const bad = written.trim() !== "" && !time;
    setWrong(bad);
    setOpen(false);
    setActive(-1);
    if (time) setText(shortTime(time));
    if (time !== value) onChange(time);
  };

  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={wrong ? "No entendí esa hora. Escribila así: 9:30." : error}
      className={className}
    >
      {(control) => (
        <>
          <input
            {...control}
            ref={input}
            type="text"
            role="combobox"
            aria-autocomplete="none"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            placeholder="9:30"
            disabled={disabled}
            className="y-input y-tnum"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setWrong(false);
              setActive(-1);
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onBlur={(event) => commit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive(open && active >= 0 ? (active + step + 96) % 96 : nearest);
                setOpen(true);
              } else if (event.key === "Enter") {
                const slot = open ? SLOTS[active] : undefined;
                // Con una hora marcada, Enter la elige y no manda el formulario.
                if (slot) event.preventDefault();
                commit(slot ?? text);
              }
            }}
          />
          {open ? (
            <Floating
              kind="menu"
              anchor={anchor}
              onClose={() => {
                setOpen(false);
                setActive(-1);
              }}
              matchWidth
              maxHeight={252}
            >
              <div id={listId} role="listbox" tabIndex={-1} aria-label="Horas" className="y-times">
                {SLOTS.map((slot, i) => (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: las teclas las maneja el campo, que conserva el foco.
                  <div
                    key={slot}
                    id={`${listId}-${i}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={slot === value}
                    className={cn("y-menuitem y-tnum", i === active && "is-active")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commit(slot)}
                  >
                    {shortTime(slot)}
                  </div>
                ))}
              </div>
            </Floating>
          ) : null}
        </>
      )}
    </Field>
  );
}

const PRESETS = [30, 60, 120];

export type DurationFieldProps = FieldLook & {
  /** En minutos, o `null` si no se entendió lo escrito. */
  value: number | null;
  onChange: (minutes: number | null) => void;
  /** Cuándo empieza: con esto dice a qué hora termina. */
  start?: Date | null;
};

/** Cuánto dura: 30 min, 1 h, 2 h u otra, escrita («45», «1:30», «4 h»). Sin tope. */
export function DurationField({
  label,
  hint,
  error,
  className,
  value,
  onChange,
  start,
}: DurationFieldProps) {
  const custom = value !== null && !PRESETS.includes(value);
  const [other, setOther] = useState(custom);
  const [text, setText] = useState(value === null ? "" : formatDuration(value));
  const [wrong, setWrong] = useState(false);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (value !== null) {
      setText(formatDuration(value));
      setWrong(false);
      if (custom) setOther(true);
    }
  }
  const end = start && value ? new Date(start.getTime() + value * 60_000) : null;
  const day =
    !end || !start || sameDay(end, start)
      ? ""
      : sameDay(end, addDays(start, 1))
        ? "del día siguiente"
        : `del ${weekdayName(end)} ${end.getDate()}`;
  const ends = end ? `Termina a las ${shortTime(timeOf(end))} ${day}`.trim() : "";

  const commit = () => {
    const min = parseDuration(text);
    setWrong(min === null);
    if (min !== null) setText(formatDuration(min));
    if (min !== value) onChange(min);
  };

  return (
    <Field
      group
      label={label}
      error={wrong ? "No entendí cuánto dura. Escribilo así: 1 h 30." : error}
      hint={
        start || hint ? (
          <>
            <span role="status">{ends}</span>
            {ends && hint ? ". " : null}
            {hint}
          </>
        ) : undefined
      }
      className={className}
    >
      {(control) => (
        <>
          <ChipGroup
            aria-labelledby={control["aria-labelledby"]}
            aria-describedby={control["aria-describedby"]}
            options={[
              ...PRESETS.map((min) => ({ value: String(min), label: formatDuration(min) })),
              { value: "other", label: "Otra" },
            ]}
            value={other ? "other" : value === null ? null : String(value)}
            onChange={(next) => {
              setWrong(false);
              setOther(next === "other");
              if (next !== "other" && Number(next) !== value) onChange(Number(next));
            }}
          />
          {other ? (
            <input
              type="text"
              aria-label="Duración"
              aria-invalid={control["aria-invalid"]}
              aria-describedby={control["aria-describedby"]}
              autoComplete="off"
              placeholder="1 h 30"
              className="y-input"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setWrong(false);
              }}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
              }}
            />
          ) : null}
        </>
      )}
    </Field>
  );
}
