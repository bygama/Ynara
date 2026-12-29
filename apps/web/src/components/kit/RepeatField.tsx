"use client";

import { repeatLabel, repeatUntil } from "@ynara/core/features/reminders";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";
import { CalendarPicker } from "./CalendarPicker";
import { ChipGroup } from "./Chip";
import { addMonths, capitalize, dayAndMonth, startOfDay, weekday } from "./dates";
import { Field, type FieldProps } from "./Field";
import { Popover } from "./Popover";

const DAYS = [
  { value: "MO", label: "Lunes" },
  { value: "TU", label: "Martes" },
  { value: "WE", label: "Miércoles" },
  { value: "TH", label: "Jueves" },
  { value: "FR", label: "Viernes" },
  { value: "SA", label: "Sábado" },
  { value: "SU", label: "Domingo" },
] as const;
type Day = (typeof DAYS)[number]["value"];
const WORKDAYS = "MO,TU,WE,TH,FR";

type Kind = "never" | "daily" | "workdays" | "days" | "other";

const KINDS = [
  { value: "never", label: "Nunca" },
  { value: "daily", label: "Todos los días" },
  { value: "workdays", label: "De lunes a viernes" },
  { value: "days", label: "Elegir días" },
] as const;

/** Qué opción es una regla. Lo que estas opciones no pueden decir es `other`. */
function read(rule: string | null): { kind: Kind; days: Day[] } {
  if (!rule) return { kind: "never", days: [] };
  const body = rule
    .replace(/^RRULE:/i, "")
    .toUpperCase()
    .split(";")
    // Con intervalo 1, el comienzo de la semana no cambia nada.
    .filter((part) => !/^(UNTIL|WKST)=|^INTERVAL=1$/.test(part));
  const by = body.find((part) => part.startsWith("BYDAY="))?.slice(6);
  const freq = body.find((part) => part.startsWith("FREQ="))?.slice(5);
  if (freq === "DAILY" && body.length === 1) return { kind: "daily", days: [] };
  if (freq === "WEEKLY" && by && body.length === 2) {
    const wanted = by.split(",");
    const days = DAYS.map((d) => d.value).filter((d) => wanted.includes(d));
    if (days.length === wanted.length) {
      return { kind: days.join() === WORKDAYS ? "workdays" : "days", days };
    }
  }
  return { kind: "other", days: [] };
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** La fecha sola incluye ese día entero en la hora de la persona. */
const untilPart = (d: Date | null) =>
  d ? `;UNTIL=${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` : "";

export type RepeatFieldProps = Pick<FieldProps, "error" | "className"> & {
  label?: ReactNode;
  /** Una línea `RRULE:…`, o `null` si no se repite. */
  value: string | null;
  onChange: (rule: string | null) => void;
  /** El primer día: propone el día de la semana y desde cuándo se puede cortar. */
  start: Date;
  now?: Date;
};

/**
 * Cada cuánto se repite. Una regla que estas opciones no pueden decir («el primer lunes
 * del mes») se muestra en palabras y no se toca mientras no se elija otra.
 */
export function RepeatField({
  label = "Se repite",
  value,
  onChange,
  start,
  error,
  now = new Date(),
  className,
}: RepeatFieldProps) {
  const { kind: found, days } = read(value);
  const [kept, setKept] = useState(found === "other" ? value : null);
  if (found === "other" && kept !== value) setKept(value);
  // Los cinco días de semana elegidos uno por uno no cierran la lista de días.
  const [picking, setPicking] = useState(false);
  const [short, setShort] = useState(false);
  const kind: Kind = picking && found === "workdays" ? "days" : found;
  const until = value ? repeatUntil(value) : null;

  const emit = (next: Kind, nextDays: readonly Day[], end: Date | null) => {
    setShort(false);
    const tail = untilPart(end);
    if (next === "never") onChange(null);
    else if (next === "other") onChange(kept);
    else if (next === "daily") onChange(`RRULE:FREQ=DAILY${tail}`);
    else {
      const by = next === "workdays" ? WORKDAYS : nextDays.join();
      onChange(`RRULE:FREQ=WEEKLY;BYDAY=${by}${tail}`);
    }
  };
  const editable = kind !== "never" && kind !== "other";
  const keptSaid = kept ? capitalize(repeatLabel(kept)) : "";
  // «10 veces, todos los días» se dice igual que «Todos los días»: que no queden dos iguales.
  const keptLabel = KINDS.some((k) => k.label === keptSaid) ? "Como está ahora" : keptSaid;
  const said = value ? repeatLabel(value) : "";
  const words = [said && capitalize(said), until && `hasta el ${dayAndMonth(until, now)}`]
    .filter(Boolean)
    .join(", ");

  return (
    <div className={cn("y-repeat", className)}>
      <Field group label={label} error={error} hint={<span role="status">{words}</span>}>
        {(control) => (
          <ChipGroup
            aria-labelledby={control["aria-labelledby"]}
            aria-describedby={control["aria-describedby"]}
            options={[...KINDS, ...(kept ? [{ value: "other" as const, label: keptLabel }] : [])]}
            value={kind}
            onChange={(next) => {
              setPicking(next === "days");
              const first = DAYS[weekday(start)]?.value ?? "MO";
              if (next !== kind) emit(next, days.length ? days : [first], editable ? until : null);
            }}
          />
        )}
      </Field>
      {kind === "days" ? (
        <Field
          group
          label="Qué días"
          error={short ? "Dejá al menos un día, o elegí «Nunca»." : null}
        >
          {(control) => (
            <ChipGroup
              multiple
              aria-labelledby={control["aria-labelledby"]}
              aria-describedby={control["aria-describedby"]}
              options={DAYS}
              value={days}
              onChange={(next) => {
                if (next.length) {
                  setPicking(true);
                  emit("days", next, until);
                } else setShort(true);
              }}
            />
          )}
        </Field>
      ) : null}
      {editable ? (
        <Field group label="Hasta cuándo">
          {(control) => (
            <div className="y-repeat-until">
              <ChipGroup
                aria-labelledby={control["aria-labelledby"]}
                options={[
                  { value: "always", label: "Siempre" },
                  { value: "date", label: "Hasta un día" },
                ]}
                value={until ? "date" : "always"}
                onChange={(next) => {
                  if ((next === "date") !== (until !== null)) {
                    emit(kind, days, next === "date" ? addMonths(startOfDay(start), 1) : null);
                  }
                }}
              />
              {until ? (
                <Popover
                  label="Hasta qué día"
                  trigger={(props) => (
                    <Button {...props} size="sm" icon="agenda">
                      {`Hasta el ${dayAndMonth(until, now)}`}
                    </Button>
                  )}
                >
                  {(close) => (
                    <CalendarPicker
                      value={until}
                      min={start}
                      now={now}
                      onChange={(day) => {
                        emit(kind, days, day);
                        close();
                      }}
                    />
                  )}
                </Popover>
              ) : null}
            </div>
          )}
        </Field>
      ) : null}
    </div>
  );
}
