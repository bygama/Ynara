"use client";

import { type Ref, useState } from "react";
import { Button } from "@/components/kit/Button";
import { CalendarPicker } from "@/components/kit/CalendarPicker";
import { ChipGroup } from "@/components/kit/Chip";
import { Input } from "@/components/kit/Field";
import { Popover } from "@/components/kit/Popover";
import { TimePicker } from "@/components/kit/TimePicker";
import { parseWhen } from "./parseWhen";
import { addDays, capitalize, dayDiff, formatWhen, hhmm, relativeDay, startOfDay } from "./time";

/**
 * El día (sus 00:00) y la hora «HH:MM», o `null` si no lleva o no se entendió. `unclear`: hay
 * algo escrito que no se entendió, y `day` y `time` son los de antes. Así no se guarda.
 */
export type WhenValue = { day: Date; time: string | null; unclear?: boolean };

/** Lo que dice el campo cuando no entiende. */
export const UNCLEAR = "No entendí cuándo. Probá «mañana 19 hs» o elegilo acá abajo.";

export const whenOfDate = (d: Date): WhenValue => ({ day: startOfDay(d), time: hhmm(d) });

/** Ese día a esa hora; sin hora, a las 00:00. */
export function atWhen({ day, time }: WhenValue): Date {
  const [h, m] = (time ?? "00:00").split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
}

const CLOCK_12 = /(?:\ba\s+las?\s+)?(?<![\d:./])(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s?m\b\.?/gi;

/** «5 pm» como «a las 17»; «5 am», con el cero, que es a la mañana. */
const in24 = (text: string) =>
  text.replace(CLOCK_12, (said, h: string, min: string | undefined, half: string) => {
    if (Number(h) < 1 || Number(h) > 12) return said;
    const hour = (Number(h) % 12) + (half.toLowerCase() === "p" ? 12 : 0);
    return `a las ${String(hour).padStart(2, "0")}${min ? `:${min}` : ""}`;
  });

/**
 * Lo que dice el texto, o `null` si no se entiende o sobra un número. «Mañana 18» es a las
 * 18: acá el texto es solo cuándo, sin un título con cantidades.
 */
function readWhen(text: string, now: Date) {
  const said = in24(text.normalize("NFC"));
  const left = (used: readonly [number, number][]) =>
    [...used].reduce((t, [a, b]) => t.slice(0, a) + " ".repeat(b - a) + t.slice(b), said).trim();
  const w = parseWhen(said, now);
  if (w.hasDay && !w.hasTime && /^(?:a\s+)?\d{1,2}$/.test(left(w.used))) {
    const timed = parseWhen(said.replace(/(?:\ba\s+)?(\d{1,2})\s*$/, "a las $1"), now);
    return timed.date && timed.hasTime ? { ...timed, date: timed.date } : null;
  }
  return w.date && !/\d/.test(left(w.used)) ? { ...w, date: w.date } : null;
}

const QUICK = [
  { value: "0", label: "Hoy" },
  { value: "1", label: "Mañana" },
  { value: "7", label: "La semana que viene" },
] as const;

type Props = {
  label?: string;
  value: WhenValue;
  /** `mins`: cuánto dura, si lo escrito lo dice («mañana de 10 a 12»). */
  onChange: (value: WhenValue, mins?: number) => void;
  now: Date;
  /** De día completo: se elige solo el día. */
  wholeDay?: boolean;
  /** Se quiso guardar: se ve mientras lo escrito no se entienda. */
  error?: string | null;
  timeError?: string | null;
  ref?: Ref<HTMLInputElement>;
};

/**
 * Cuándo, para un evento, un pendiente o un recordatorio: se escribe («el jueves a las
 * 10») y se ve lo que entendió, o se elige el día y la hora.
 */
export function WhenField({
  label = "Cuándo",
  value,
  onChange,
  now,
  wholeDay = false,
  error,
  timeError,
  ref,
}: Props) {
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  /** El valor al empezar a escribir: cada tecla se lee desde ahí, no desde la anterior. */
  const [base, setBase] = useState(value);
  const [known, setKnown] = useState(value);
  // El valor cambió desde afuera: lo escrito ya no es lo que vale.
  if (value !== known) {
    setKnown(value);
    setText("");
    setSaid(null);
  }
  const emit = (next: WhenValue, mins?: number) => {
    setKnown(next);
    onChange(next, mins);
  };

  const read = (next: string) => {
    const from = text ? base : value;
    if (!text) setBase(value);
    setText(next);
    if (!next.trim()) {
      setSaid(null);
      emit({ day: value.day, time: value.time });
      return;
    }
    const w = readWhen(next, now);
    if (!w) {
      setSaid(UNCLEAR);
      emit({ ...from, unclear: true });
      return;
    }
    // Solo la hora: queda el día elegido, salvo que sea hoy y esa hora ya haya pasado.
    const day =
      w.hasDay || dayDiff(from.day, now) === 0 ? startOfDay(w.date) : startOfDay(from.day);
    const time = w.hasTime ? hhmm(w.date) : from.time;
    const at = { day, time };
    setSaid(`Entendí ${wholeDay || !time ? relativeDay(day, now) : formatWhen(atWhen(at), now)}.`);
    emit(at, w.durationMin);
  };
  /** Elegir con los botones deja atrás lo escrito. */
  const pick = (day: Date, time: string | null) => {
    setText("");
    setSaid(null);
    emit({ day, time });
  };

  const diff = String(dayDiff(value.day, now));
  const quick = QUICK.find((q) => q.value === diff)?.value ?? null;
  return (
    <div className="y-agenda-when">
      <Input
        ref={ref}
        label={label}
        value={text}
        placeholder="el jueves a las 10"
        autoComplete="off"
        error={value.unclear ? error : null}
        hint={<span role="status">{said}</span>}
        onChange={(e) => read(e.target.value)}
      />
      <div className="y-agenda-when-days">
        <ChipGroup
          label="Día"
          options={QUICK}
          value={quick}
          onChange={(n) => pick(addDays(now, Number(n)), value.time)}
        />
        <Popover
          label="Elegir el día"
          trigger={(props) => (
            <Button {...props} size="sm" icon="agenda">
              {quick === null ? capitalize(relativeDay(value.day, now)) : "Otro día"}
            </Button>
          )}
        >
          {(close) => (
            <CalendarPicker
              value={value.day}
              now={now}
              onChange={(day) => {
                pick(day, value.time);
                close();
              }}
            />
          )}
        </Popover>
      </div>
      {wholeDay ? null : (
        <TimePicker
          label="Hora"
          value={value.time}
          error={timeError}
          onChange={(time) => pick(value.day, time)}
        />
      )}
    </div>
  );
}
