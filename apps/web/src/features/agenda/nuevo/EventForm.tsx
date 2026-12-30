"use client";

import { repeatLabel } from "@ynara/core/features/reminders";
import {
  type AgendaEvent,
  type EventCreate,
  EventPatchSchema,
  type Mode,
} from "@ynara/shared-schemas";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { CalendarPicker } from "@/components/kit/CalendarPicker";
import { ChipGroup } from "@/components/kit/Chip";
import { Field, focusFirstError, Input, Textarea } from "@/components/kit/Field";
import { Popover } from "@/components/kit/Popover";
import { RepeatField } from "@/components/kit/RepeatField";
import { Disclosure } from "@/components/kit/Tabs";
import { DurationField } from "@/components/kit/TimePicker";
import { Switch } from "@/components/kit/Toggle";
import { MODES } from "@/components/ui/modes";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useDayEvents } from "./data";
import { type DayEvent, nextFree } from "./day";
import { clashAt, firstOfRule, isRule, NO_DATES, toDay } from "./eventView";
import {
  addDays,
  dayDiff,
  formatDuration,
  formatWhen,
  isoLocal,
  MIN_MS,
  relativeDay,
  shortHour,
  startOfDay,
} from "./time";
import { atWhen, UNCLEAR, WhenField, type WhenValue, whenOfDate } from "./WhenField";

export type EventValues = {
  title: string;
  start: Date;
  /** Duración en minutos (de día completo, días enteros). */
  mins: number;
  allDay: boolean;
  mode: Mode | null;
  location: string | null;
  /** Las líneas de la repetición, o `null` si es una sola vez. */
  recurrence: string[] | null;
  notes: string | null;
  url: string | null;
};

type Props = {
  initial: EventValues;
  now: Date;
  /** El evento que se edita: no se avisa que pasó si no se le cambió la fecha. */
  existing?: AgendaEvent;
  /** Por qué no se puede cambiar cuándo es (una serie, algo de días enteros). */
  fixedWhen?: string;
  /**
   * Se mueve una sola fecha de una serie, la de esta `key`: se elige cuándo es y cuánto dura,
   * lo único que cambia. Las demás de la serie sí cuentan como choque.
   */
  onlyDate?: string;
  /** El campo que recibe el foco al aparecer. Sin él, no se mueve. */
  focus?: "title" | "when";
  submit: string;
  /** Hay un guardado en curso de antes (la hoja se cerró y se volvió a abrir): no se suma otro. */
  busy?: boolean;
  /** Lo que se dice si no se pudo guardar, o cómo se dice cada error. */
  failed: string | ((error: unknown) => string);
  onSubmit: (values: EventValues) => Promise<void>;
  onCancel: () => void;
  /** Lo escrito iba para un recordatorio: no dura nada, solo avisa. */
  onReminder?: (title: string, at: Date) => void;
  /** Los que se están borrando: con esos no se pisa. */
  hidden?: ReadonlySet<string>;
};

const DAY_MIN = 24 * 60;
const PICK_MODES = MODES.filter((m) => m.id !== "memoria").map((m) => ({
  value: m.id,
  label: m.label,
}));

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Lo que se manda al crear: solo lo que tiene algo. */
export function toEventCreate(v: EventValues): EventCreate {
  return {
    title: v.title,
    start_at: isoLocal(v.start),
    duration_min: v.mins,
    mode: v.mode,
    ...(v.location ? { location: v.location } : {}),
    ...(v.allDay ? { all_day: true } : {}),
    ...(v.recurrence ? { recurrence: v.recurrence } : {}),
    ...(v.allDay || v.recurrence ? { time_zone: localZone() } : {}),
    ...(v.notes ? { notes: v.notes } : {}),
    ...(v.url ? { meeting_url: v.url } : {}),
  };
}

/** El enlace con `https://` si se escribió sin él, o por qué no sirve (lo mismo que el backend). */
function readUrl(text: string): { url: string } | { error: string } {
  const url = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`;
  const read = EventPatchSchema.shape.meeting_url.safeParse(url);
  if (!read.success) {
    const [issue] = read.error.issues;
    return {
      error: `${issue?.code === "too_big" ? "El enlace es demasiado largo" : issue?.message}.`,
    };
  }
  return URL.canParse(url) && new URL(url).hostname.includes(".")
    ? { url }
    : { error: "Pegá un enlace que empiece con https://." };
}

type Errors = Partial<Record<"title" | "when" | "time" | "mins" | "rule" | "url" | "save", string>>;

/** Los campos de un evento, con la vista previa de lo que va a quedar: crear, editar y duplicar. */
export function EventForm({
  initial,
  now,
  existing,
  fixedWhen,
  onlyDate,
  focus,
  submit: submitLabel,
  busy = false,
  failed,
  onSubmit,
  onCancel,
  onReminder,
  hidden,
}: Props) {
  const id = useId();
  const reduced = useReducedMotion();
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const whenRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(initial.title);
  const [when, setWhen] = useState<WhenValue>(() => whenOfDate(initial.start));
  const [mins, setMins] = useState<number | null>(initial.allDay ? 60 : initial.mins);
  const [mode, setMode] = useState<Mode | null>(initial.mode);
  const [location, setLocation] = useState(initial.location ?? "");
  const [allDay, setAllDay] = useState(initial.allDay);
  const [lastDay, setLastDay] = useState<Date | null>(null);
  const [rule, setRule] = useState(() => initial.recurrence?.find(isRule) ?? null);
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [url, setUrl] = useState(initial.url ?? "");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Errors>({});

  useEffect(() => {
    (focus === "when" ? whenRef : focus === "title" ? titleRef : null)?.current?.focus();
  }, [focus]);

  const series = Boolean(initial.recurrence?.length);
  // Con varias reglas (o ninguna que se entienda) la repetición no se toca desde acá.
  const canRepeat = !series || initial.recurrence?.filter(isRule).length === 1;
  const rest = initial.recurrence?.filter((line) => !isRule(line)) ?? [];
  const recurrence = !canRepeat ? initial.recurrence : rule ? [rule, ...rest] : null;

  // Sin tocar la fecha queda la de siempre, con sus segundos.
  const first = whenOfDate(initial.start);
  const moved =
    !fixedWhen && (when.time !== first.time || when.day.getTime() !== first.day.getTime());
  const picked =
    allDay && !fixedWhen ? when.day : moved ? (when.time ? atWhen(when) : null) : initial.start;
  // «Los lunes» desde un miércoles empieza el lunes: se muestra y se guarda esa fecha.
  const pickedTime = picked?.getTime() ?? null;
  const start = useMemo(() => {
    if (pickedTime === null) return null;
    const at = new Date(pickedTime);
    return rule && !series ? firstOfRule(rule, at, allDay) : at;
  }, [pickedTime, rule, series, allDay]);
  // Una regla que termina antes de empezar no da ninguna fecha: el evento no se vería nunca.
  const seriesFrom = existing?.start_at;
  const noDates = useMemo(() => {
    if (!rule) return false;
    if (!series) return pickedTime !== null && start === null;
    if (rule === initial.recurrence?.find(isRule)) return false;
    return seriesFrom !== undefined && !firstOfRule(rule, new Date(seriesFrom), allDay);
  }, [rule, initial.recurrence, series, pickedTime, start, seriesFrom, allDay]);
  const last = lastDay && lastDay > when.day ? lastDay : when.day;
  const length = fixedWhen ? initial.mins : allDay ? (dayDiff(last, when.day) + 1) * DAY_MIN : mins;
  // Se puede agendar algo pasado (para dejarlo anotado), pero se avisa.
  const past =
    start !== null &&
    start < (allDay ? startOfDay(now) : now) &&
    !fixedWhen &&
    (!existing || moved);

  const preview = () => {
    if (noDates) return NO_DATES;
    if (series && fixedWhen && !recurrence) return `Queda solo ${formatWhen(initial.start, now)}.`;
    if (fixedWhen) return fixedWhen;
    if (!start || !length) return "Elegí el día y la hora.";
    const says = allDay
      ? `${relativeDay(start, now)}${length > DAY_MIN ? ` ${toDay(relativeDay(addDays(start, length / DAY_MIN - 1), now))}` : ""}, todo el día`
      : `${formatWhen(start, now)} · ${formatDuration(length)}`;
    return [title.trim() || "Sin título", says, rule && repeatLabel(rule)]
      .filter(Boolean)
      .join(" · ");
  };

  const [moreOpen, setMoreOpen] = useState(
    Boolean(initial.location || initial.notes || initial.url || initial.allDay || series),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || busy) return;
    const link = url.trim() ? readUrl(url.trim()) : { url: null };
    const found: Errors = {
      ...(title.trim() ? {} : { title: "Ponele un título." }),
      ...(when.unclear ? { when: UNCLEAR } : {}),
      ...(start || noDates ? {} : { time: "Falta la hora." }),
      ...(noDates ? { rule: NO_DATES } : {}),
      ...(length ? {} : { mins: "Falta cuánto dura." }),
      ...("error" in link ? { url: link.error } : {}),
    };
    setErrors(found);
    if (Object.keys(found).length || !start || !length || "error" in link) {
      // Un error adentro de «Más opciones» cerrado no se vería.
      if (found.rule || found.url) setMoreOpen(true);
      focusFirstError(formRef.current, { reduced });
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        title: title.trim(),
        start,
        mins: length,
        allDay,
        mode,
        location: location.trim() || null,
        recurrence,
        notes: notes.trim() || null,
        url: link.url,
      });
    } catch (error) {
      setErrors({ save: typeof failed === "string" ? failed : failed(error) });
      setSaving(false);
    }
  };

  return (
    <form ref={formRef} className="y-agenda-form" onSubmit={submit} noValidate>
      <p className="y-agenda-preview" aria-live="polite">
        {preview()}
        {past ? (
          <span className="y-agenda-past">
            {existing ? "Eso ya pasó, ¿lo dejo igual?" : "Eso ya pasó, ¿lo agendo igual?"}
          </span>
        ) : null}
      </p>
      {onlyDate ? (
        <p className="y-small">
          Las demás de la serie quedan igual. Para cambiarlas todas, volvé y tocá «Editar».
        </p>
      ) : (
        <Input
          ref={titleRef}
          label="Qué"
          value={title}
          autoComplete="off"
          error={errors.title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {fixedWhen ? null : (
        <>
          <WhenField
            ref={whenRef}
            value={when}
            now={now}
            wholeDay={allDay}
            error={errors.when}
            timeError={errors.time}
            onChange={(next, dura) => {
              setWhen(next);
              if (dura) setMins(dura);
            }}
          />
          {allDay ? (
            <Field group label="Hasta">
              {() => (
                <Popover
                  label="Hasta qué día"
                  trigger={(props) => (
                    <Button {...props} size="sm" icon="agenda" className="y-agenda-until">
                      {last > when.day ? `Hasta ${relativeDay(last, now)}` : "Es un solo día"}
                    </Button>
                  )}
                >
                  {(close) => (
                    <CalendarPicker
                      value={last}
                      min={when.day}
                      now={now}
                      onChange={(day) => {
                        setLastDay(day);
                        close();
                      }}
                    />
                  )}
                </Popover>
              )}
            </Field>
          ) : (
            <DurationField
              label="Duración"
              value={mins}
              start={start}
              error={errors.mins}
              onChange={setMins}
            />
          )}
          {start && length && !allDay && !past ? (
            <Clash
              start={start}
              mins={length}
              now={now}
              skip={(e) => (onlyDate ? e.key === onlyDate : e.id === existing?.id)}
              hidden={hidden}
              rule={rule}
              onMove={(to) => setWhen(whenOfDate(to))}
            />
          ) : null}
        </>
      )}
      {onlyDate ? null : (
        <>
          <Field group label="Modo">
            {(control) => (
              <ChipGroup
                aria-labelledby={control["aria-labelledby"]}
                options={PICK_MODES}
                value={mode}
                onChange={setMode}
              />
            )}
          </Field>
          <Disclosure summary="Más opciones" open={moreOpen} onToggle={setMoreOpen}>
            {existing ? null : (
              <div className="y-agenda-switch-row">
                <span id={`${id}-dia`}>Todo el día</span>
                <Switch checked={allDay} onChange={setAllDay} aria-labelledby={`${id}-dia`} />
              </div>
            )}
            {canRepeat && (series || !fixedWhen) ? (
              <RepeatField
                value={rule}
                onChange={setRule}
                start={picked ?? when.day}
                now={now}
                error={noDates ? errors.rule : null}
              />
            ) : null}
            <Input
              label="Dónde"
              value={location}
              autoComplete="off"
              onChange={(e) => setLocation(e.target.value)}
            />
            <Input
              label="Enlace de la reunión"
              type="url"
              inputMode="url"
              value={url}
              placeholder="https://"
              autoComplete="off"
              error={errors.url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <Textarea
              label="Notas"
              rows={3}
              maxLength={4000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Disclosure>
        </>
      )}
      {onReminder ? (
        <p className="y-small">
          ¿Solo querés que te avise?{" "}
          <button
            type="button"
            className="y-link-btn"
            disabled={saving}
            onClick={() => onReminder(title.trim(), start ?? initial.start)}
          >
            Hacelo un recordatorio
          </button>
        </p>
      ) : null}
      {errors.save ? (
        <p className="y-field-error" role="alert">
          {errors.save}
        </p>
      ) : null}
      {busy && !saving ? (
        <p className="y-small">Todavía estoy guardando el cambio anterior.</p>
      ) : null}
      <div className="y-agenda-form-foot">
        {/* Con el guardado en camino no hay qué cancelar, y si falla se dice acá. */}
        <Button disabled={saving} onClick={onCancel}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          state={saving ? "loading" : "idle"}
          loadingText="Guardando…"
          disabled={busy && !saving}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Con qué se pisa a esa hora, y el próximo rato libre. Pide lo de ese día si no está. */
function Clash({
  start,
  mins,
  now,
  skip,
  hidden,
  rule,
  onMove,
}: {
  start: Date;
  mins: number;
  now: Date;
  /** Lo que se mueve: con eso mismo no se pisa. */
  skip: (event: DayEvent) => boolean;
  hidden?: ReadonlySet<string>;
  /** Si se repite, el rato libre tiene que caer en un día de la regla. */
  rule: string | null;
  onMove: (to: Date) => void;
}) {
  const dayTime = startOfDay(start).getTime();
  const from = useMemo(() => new Date(dayTime), [dayTime]);
  const { events, isSuccess, isPlaceholderData } = useDayEvents(from, 3);
  const others = events.filter((e) => !skip(e) && !hidden?.has(e.id));
  const clash =
    isSuccess && !isPlaceholderData
      ? clashAt(others, start, new Date(start.getTime() + mins * MIN_MS))
      : null;
  const fits = (at: Date) => !rule || firstOfRule(rule, at, false)?.getTime() === at.getTime();
  const free = clash ? nextFree(others, start, mins, now, fits) : null;
  return (
    <div role="status" className="y-agenda-clash-note">
      {clash ? (
        <>
          <p className="y-agenda-clash">
            Se pisa {formatDuration(clash.minutes)} con «{clash.event.title}».
          </p>
          {free ? (
            <Button size="sm" onClick={() => onMove(free)}>
              {dayDiff(free, start) === 0
                ? `Pasarlo a las ${shortHour(free)}`
                : `Pasarlo ${toDay(relativeDay(free, now))} ${shortHour(free)} hs`}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
