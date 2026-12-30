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

/** El día (sus 00:00) y la hora «HH:MM», o `null` si no lleva o no se entendió. */
export type WhenValue = { day: Date; time: string | null };

export const whenOfDate = (d: Date): WhenValue => ({ day: startOfDay(d), time: hhmm(d) });

/** Ese día a esa hora; sin hora, a las 00:00. */
export function atWhen({ day, time }: WhenValue): Date {
  const [h, m] = (time ?? "00:00").split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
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

  const read = (next: string) => {
    setText(next);
    if (!next.trim()) {
      setSaid(null);
      return;
    }
    const w = parseWhen(next, now);
    if (!w.date) {
      setSaid("No entendí cuándo. Probá «mañana 19 hs» o elegilo acá abajo.");
      return;
    }
    // Solo la hora: queda el día elegido, salvo que sea hoy y esa hora ya haya pasado.
    const day =
      w.hasDay || dayDiff(value.day, now) === 0 ? startOfDay(w.date) : startOfDay(value.day);
    const time = w.hasTime ? hhmm(w.date) : value.time;
    const at = { day, time };
    setSaid(`Entendí ${wholeDay || !time ? relativeDay(day, now) : formatWhen(atWhen(at), now)}.`);
    onChange(at, w.durationMin);
  };
  /** Elegir con los botones deja atrás lo escrito. */
  const pick = (next: WhenValue) => {
    setText("");
    setSaid(null);
    onChange(next);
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
        error={error}
        hint={<span role="status">{said}</span>}
        onChange={(e) => read(e.target.value)}
      />
      <div className="y-agenda-when-days">
        <ChipGroup
          label="Día"
          options={QUICK}
          value={quick}
          onChange={(n) => pick({ ...value, day: addDays(now, Number(n)) })}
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
                pick({ ...value, day });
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
          onChange={(time) => pick({ ...value, time })}
        />
      )}
    </div>
  );
}
