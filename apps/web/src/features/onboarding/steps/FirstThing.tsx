"use client";

import { useCreateReminder } from "@ynara/core/features/reminders";
import { useCreateTask } from "@ynara/core/features/today";
import { type FormEvent, useId, useMemo, useRef, useState } from "react";
import { Chip } from "@/components/kit/Chip";
import { Input } from "@/components/kit/Field";
import { Button } from "@/components/ui/Button";
import { parseWhen, titleFrom } from "@/features/agenda/nuevo/parseWhen";
import {
  capitalize,
  dayDiff,
  formatWhen,
  isoLocal,
  relativeDay,
} from "@/features/agenda/nuevo/time";
import { StepFooter } from "../components/StepFooter";
import { StepShell } from "../components/StepShell";
import { FIRST_THING_COPY, FIRST_THING_EXAMPLES } from "../constants";

/** El tope del título de un pendiente en el backend. */
const TITLE_MAX = 200;

type Plan = {
  title: string;
  /** Con fecha es un recordatorio; sin fecha, un pendiente. */
  at: Date | null;
  when: string;
  /** Lo que se dice al terminar. */
  done: string;
};

const toDo = (title: string, when: string): Plan => ({
  title,
  at: null,
  when,
  done: `«${title}» ya está en tus pendientes.`,
});

/**
 * Qué se va a anotar. Con día u hora, un recordatorio; lo que falta se supone (las 9, o la
 * próxima vez que llega esa hora) y queda a la vista. Sin nada de eso, o si ese momento ya
 * pasó, un pendiente: un recordatorio para atrás no recuerda nada.
 */
function understand(text: string, now: Date): Plan {
  const { date, hasTime, used } = parseWhen(text, now);
  const whole = capitalize(text);
  if (!date) return toDo(whole, "sin fecha");
  const title = titleFrom(text, used) || whole;
  if (date <= now) {
    return !hasTime && dayDiff(date, now) === 0
      ? toDo(title, "para hoy. Con una hora, es un recordatorio")
      : toDo(whole, "porque ese momento ya pasó");
  }
  const when = hasTime
    ? formatWhen(date, now)
    : `${relativeDay(date, now)} a las 9, porque no me dijiste la hora`;
  return {
    title,
    at: date,
    when,
    done: `Recordatorio para ${formatWhen(date, now)}: «${title}».`,
  };
}

/**
 * El primer logro de la bienvenida: algo que no hay que olvidarse, anotado de verdad en
 * la cuenta. Se puede saltar. `onDone` recibe la frase que dice qué quedó, o `null` si siguió
 * sin anotar nada.
 */
export function FirstThing({ onDone }: { onDone: (noted: string | null) => void }) {
  const reminder = useCreateReminder();
  const task = useCreateTask();
  const [text, setText] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);
  const planId = useId();
  const clean = text.trim();
  const plan = useMemo(() => (clean ? understand(clean, new Date()) : null), [clean]);
  const saving = reminder.isPending || task.isPending;
  // El fallo del que se está por mandar: el otro pudo fallar antes de cambiar el texto.
  const failed = (plan?.at ? reminder : task).isError;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!plan || saving) return;
    // De nuevo, con la hora de ahora: entre escribirlo y mandarlo pudo pasar el momento.
    const { title, at, done } = understand(clean, new Date());
    const after = { onSuccess: () => onDone(done) };
    if (at) reminder.mutate({ text: title, remind_at: isoLocal(at) }, after);
    else task.mutate({ title }, after);
  };

  return (
    <StepShell
      title={FIRST_THING_COPY.title}
      subtitle={FIRST_THING_COPY.subtitle}
      footer={
        <StepFooter
          onBack={() => onDone(null)}
          backLabel="Ahora no"
          loading={saving}
          customNext={
            <Button
              type="submit"
              form="first-thing-form"
              fullWidth
              // Quien no ve la pantalla escucha qué se va a anotar justo antes de aceptarlo.
              aria-describedby={planId}
              disabled={!plan || saving}
            >
              {saving ? "Anotando…" : "Anotarlo"}
            </Button>
          }
        />
      }
    >
      <form id="first-thing-form" onSubmit={onSubmit} noValidate>
        <Input
          ref={fieldRef}
          label="Para no olvidarte"
          placeholder="Ej. pagar la luz el viernes"
          autoComplete="off"
          maxLength={TITLE_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          error={failed ? "No pude anotarlo. Probá de nuevo, o seguí y lo sumás desde Hoy." : null}
        />
      </form>
      {plan ? null : (
        <div className="y-chips">
          {FIRST_THING_EXAMPLES.map((example) => (
            <Chip
              key={example}
              onClick={() => {
                setText(example);
                fieldRef.current?.focus();
              }}
            >
              {example}
            </Chip>
          ))}
        </div>
      )}
      <p id={planId} className="y-onb-understood">
        {plan ? (
          <>
            {plan.at ? "Te armo un recordatorio" : "Queda en tus pendientes"}: <b>«{plan.title}»</b>
            , {plan.when}.
          </>
        ) : null}
      </p>
    </StepShell>
  );
}
