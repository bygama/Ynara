"use client";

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

/**
 * Qué se va a anotar. Sin día no se supone ninguno: queda sin fecha y con el texto entero,
 * así una hora suelta no se pierde. Con día y sin hora va a las 9, y se dice; si es hoy
 * queda sin hora, como en Hoy: las 9 ya pudieron pasar.
 */
function understand(text: string, now: Date): { title: string; at: Date | null; when: string } {
  const parsed = parseWhen(text, now);
  if (!parsed.date || !parsed.hasDay) {
    return { title: capitalize(text), at: null, when: "sin fecha" };
  }
  const title = titleFrom(text, parsed.used) || capitalize(text);
  if (!parsed.hasTime && dayDiff(parsed.date, now) === 0)
    return { title, at: null, when: "para hoy" };
  return {
    title,
    at: parsed.date,
    when: parsed.hasTime
      ? formatWhen(parsed.date, now)
      : `${relativeDay(parsed.date, now)} a las 9, porque no me dijiste la hora`,
  };
}

/**
 * El primer logro de la bienvenida: algo que no hay que olvidarse, anotado de verdad en
 * Hoy. Se puede saltar. `onDone` recibe el título anotado, o `null` si siguió sin anotar.
 */
export function FirstThing({ onDone }: { onDone: (noted: string | null) => void }) {
  const create = useCreateTask();
  const [text, setText] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);
  const planId = useId();
  const clean = text.trim();
  const plan = useMemo(() => (clean ? understand(clean, new Date()) : null), [clean]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!plan || create.isPending) return;
    const { title, at } = plan;
    create.mutate(
      { title, ...(at ? { scheduled_at: isoLocal(at) } : {}) },
      { onSuccess: () => onDone(title) },
    );
  };

  return (
    <StepShell
      title={FIRST_THING_COPY.title}
      subtitle={FIRST_THING_COPY.subtitle}
      footer={
        <StepFooter
          onBack={() => onDone(null)}
          backLabel="Ahora no"
          loading={create.isPending}
          customNext={
            <Button
              type="submit"
              form="first-thing-form"
              fullWidth
              // Quien no ve la pantalla escucha qué se va a anotar justo antes de aceptarlo.
              aria-describedby={planId}
              disabled={!plan || create.isPending}
            >
              {create.isPending ? "Anotando…" : "Anotarlo"}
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
          error={
            create.isError
              ? "No pude anotarlo. Probá de nuevo, o seguí y lo sumás desde Hoy."
              : null
          }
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
            Anoto <b>«{plan.title}»</b>, {plan.when}.
          </>
        ) : null}
      </p>
    </StepShell>
  );
}
