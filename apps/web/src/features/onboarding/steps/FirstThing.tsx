"use client";

import { useMutation } from "@tanstack/react-query";
import { fetchReminders, repeatLabel, useCreateReminder } from "@ynara/core/features/reminders";
import { useCreateTask } from "@ynara/core/features/today";
import { TasksResponseSchema } from "@ynara/shared-schemas";
import { type FormEvent, useId, useMemo, useRef, useState } from "react";
import { Chip } from "@/components/kit/Chip";
import { Input } from "@/components/kit/Field";
import { Button } from "@/components/ui/Button";
import { firstOfRule } from "@/features/agenda/nuevo/eventView";
import { type ParsedWhen, parseWhen, titleFrom } from "@/features/agenda/nuevo/parseWhen";
import {
  capitalize,
  dayDiff,
  formatWhen,
  isoLocal,
  relativeDay,
} from "@/features/agenda/nuevo/time";
import { api } from "@/lib/api";
import { StepFooter } from "../components/StepFooter";
import { StepShell } from "../components/StepShell";
import { FIRST_THING_COPY, FIRST_THING_EXAMPLES } from "../constants";
import { BEFORE_HOUR, readRepeat } from "../repeatWords";

/** El tope del título de un pendiente en el backend. */
const TITLE_MAX = 200;

type Plan = {
  title: string;
  /** Cómo se repite (la línea `RRULE:…`), si se repite. */
  rule?: string;
  /** Con fecha es un recordatorio; sin fecha, un pendiente. */
  at: Date | null;
  when: string;
  /** Se supuso si la hora es de mañana o de tarde: se puede cambiar. */
  guessedPart?: boolean;
  /** Lo que se dice al terminar. */
  done: string;
};

const toDo = (title: string, when: string): Plan => ({
  title,
  at: null,
  when,
  done: `«${title}» ya está en tus pendientes.`,
});

/** «mañana a las 7 de la tarde»: lo supuesto se dice con todas las letras. */
function guessedText(date: Date, now: Date): string {
  const hour = date.getHours() % 12 || 12;
  const minutes = date.getMinutes() ? `:${String(date.getMinutes()).padStart(2, "0")}` : "";
  const part = date.getHours() < 12 ? "mañana" : "tarde";
  return `${relativeDay(date, now)} a la${hour === 1 ? "" : "s"} ${hour}${minutes} de la ${part}`;
}

function momentText(date: Date, { hasTime, guessedPart }: ParsedWhen, now: Date): string {
  if (guessedPart) return guessedText(date, now);
  return hasTime
    ? formatWhen(date, now)
    : `${relativeDay(date, now)} a las 9, porque no me dijiste la hora`;
}

/** `rest`: el texto sin la repetición, para leerle la hora y sacar el título. */
function repeating(rule: string, text: string, rest: string, now: Date, morning: boolean): Plan {
  if (BEFORE_HOUR.test(rest) && !parseWhen(rest.replace(BEFORE_HOUR, " "), now).hasTime) {
    return toDo(capitalize(text), "sin fecha, porque no me quedó clara la hora");
  }
  const read = parseWhen(rest, now, { morning });
  const { date, used } = read;
  const start = date ?? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9);
  const first = firstOfRule(rule, start, false, now) ?? start;
  const title = titleFrom(rest, used) || capitalize(text);
  const label = repeatLabel(rule);
  return {
    title,
    rule,
    at: first,
    when: `${label}. El primero, ${momentText(first, read, now)}`,
    guessedPart: read.guessedPart,
    done: `Recordatorio ${label}: «${title}». El primero, ${formatWhen(first, now)}.`,
  };
}

/** Lo que se mandó: si falla y se prueba de nuevo sin cambiar nada, es lo mismo otra vez. */
type Attempt = { text: string; morning: boolean; plan: Plan; again: boolean };

/** ¿Ya está en la cuenta? Un pedido que falló pudo haberse guardado sin que llegue la respuesta. */
async function alreadySaved({
  title,
  at,
  rule,
}: Pick<Plan, "title" | "at" | "rule">): Promise<boolean> {
  if (!at) {
    const { items } = TasksResponseSchema.parse(await api.get<unknown>("/v1/tasks"));
    return items.some((t) => t.title === title && t.status === "pending");
  }
  return (await fetchReminders()).some(
    (r) =>
      r.text === title &&
      (r.recurrence ?? undefined) === rule &&
      new Date(r.remind_at).getTime() === at.getTime(),
  );
}

/**
 * Qué se va a anotar. Con día u hora, un recordatorio; lo que falta se supone (las 9, o la
 * próxima vez que llega esa hora) y queda a la vista. Sin nada de eso, o si ese momento ya
 * pasó, un pendiente: un recordatorio para atrás no recuerda nada. Lo que se repite, se
 * repite; si no se entiende cómo, dice que avisa una vez. `morning`: la hora que quedó sin
 * aclarar es de la mañana.
 */
function understand(text: string, now: Date, morning: boolean): Plan {
  const { rule, unread, rest } = readRepeat(text);
  if (rule) return repeating(rule, text, rest, now, morning);
  const read = parseWhen(rest, now, { morning });
  const { date, hasTime, used } = read;
  const whole = capitalize(text);
  if (!date) {
    return toDo(whole, `sin fecha${unread ? ", porque no entendí cada cuánto se repite" : ""}`);
  }
  // Sin entender la repetición no se sabe qué sacar: el título es lo que dijo, entero.
  const title = unread ? whole : titleFrom(text, used) || whole;
  if (date <= now) {
    return !hasTime && dayDiff(date, now) === 0
      ? toDo(title, "para hoy. Con una hora, es un recordatorio")
      : toDo(whole, "porque ese momento ya pasó");
  }
  const once = unread ? ". Te aviso esta sola vez: cómo se repite lo elegís en la Agenda" : "";
  return {
    title,
    at: date,
    when: `${momentText(date, read, now)}${once}`,
    guessedPart: read.guessedPart,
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
  const [morning, setMorning] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const planId = useId();
  const clean = text.trim();
  const { plan, canSwitch } = useMemo(() => {
    const now = new Date();
    const plan = clean ? understand(clean, now, morning) : null;
    // No se ofrece una hora que ya pasó.
    const canSwitch = Boolean(plan?.guessedPart && understand(clean, now, !morning).at);
    return { plan, canSwitch };
  }, [clean, morning]);
  const write = (next: string) => {
    setText(next);
    setMorning(false);
  };
  const save = useMutation({
    mutationFn: async ({ plan: { title, at, rule }, again }: Attempt) => {
      if (again && (await alreadySaved({ title, at, rule }))) return;
      if (!at) await task.mutateAsync({ title });
      else {
        await reminder.mutateAsync({
          text: title,
          remind_at: isoLocal(at),
          ...(rule ? { recurrence: rule } : {}),
        });
      }
    },
  });
  const saving = save.isPending;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!plan || saving) return;
    // De nuevo, con la hora de ahora: entre escribirlo y mandarlo pudo pasar el momento.
    const now = new Date();
    const same = save.variables?.text === clean && save.variables.morning === morning;
    const failed = save.isError && same ? save.variables.plan : null;
    const again = failed !== null && (failed.at === null || failed.at > now);
    const next = again ? failed : understand(clean, now, morning);
    const attempt = { text: clean, morning, plan: next, again };
    save.mutate(attempt, { onSuccess: () => onDone(attempt.plan.done) });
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
          onChange={(event) => write(event.target.value)}
          error={
            save.isError ? "No pude anotarlo. Probá de nuevo, o seguí y lo sumás desde Hoy." : null
          }
        />
      </form>
      {plan ? null : (
        <div className="y-chips">
          {FIRST_THING_EXAMPLES.map((example) => (
            <Chip
              key={example}
              onClick={() => {
                write(example);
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
      {canSwitch ? (
        <div className="y-chips">
          <Chip disabled={saving} onClick={() => setMorning(!morning)}>
            {morning ? "Es a la tarde" : "Es a la mañana"}
          </Chip>
        </div>
      ) : null}
    </StepShell>
  );
}
