"use client";

import { repeatLabel } from "@ynara/core/features/reminders";
import { type FormEvent, useMemo, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { focusFirstError, Input } from "@/components/kit/Field";
import { RepeatField } from "@/components/kit/RepeatField";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { firstOfRule, NO_DATES } from "./eventView";
import { formatWhen } from "./time";
import { atWhen, UNCLEAR, WhenField, type WhenValue, whenOfDate } from "./WhenField";

export type ReminderValues = { text: string; at: Date; rule: string | null };

type Props = {
  initial: ReminderValues;
  now: Date;
  /** Se está editando uno que ya existe: su hora de siempre vale aunque haya pasado. */
  editing?: boolean;
  submit: string;
  failed: string;
  onSubmit: (values: ReminderValues) => Promise<void>;
  onCancel: () => void;
};

/** Los campos de un recordatorio, con la vista previa de cuándo avisa: crear y editar. */
export function ReminderForm({
  initial,
  now,
  editing = false,
  submit: submitLabel,
  failed,
  onSubmit,
  onCancel,
}: Props) {
  const reduced = useReducedMotion();
  const formRef = useRef<HTMLFormElement>(null);
  const [text, setText] = useState(initial.text);
  const [when, setWhen] = useState<WhenValue>(() => whenOfDate(initial.at));
  const [rule, setRule] = useState(initial.rule);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{
    text?: string;
    when?: string;
    time?: string;
    rule?: string;
    save?: string;
  }>({});

  const first = whenOfDate(initial.at);
  const moved = when.time !== first.time || when.day.getTime() !== first.day.getTime();
  // Sin tocar la hora queda la de siempre, con sus segundos.
  const pickedTime = moved
    ? when.time === null
      ? null
      : atWhen(when).getTime()
    : initial.at.getTime();
  // «Los lunes» desde un miércoles avisa el lunes: se muestra esa fecha.
  const at = useMemo(() => {
    if (pickedTime === null) return null;
    const picked = new Date(pickedTime);
    return rule ? firstOfRule(rule, picked, false) : picked;
  }, [pickedTime, rule]);
  // Al cambiar cuándo es, tiene que quedarle alguna fecha por delante: si no, no avisa nunca.
  const nowTime = now.getTime();
  const noDates = useMemo(() => {
    if (!rule || pickedTime === null || (editing && !moved && rule === initial.rule)) return false;
    // Con la primera por delante ya está: solo se busca otra si esa pasó.
    if (!at) return true;
    if (at.getTime() >= nowTime) return false;
    return !firstOfRule(rule, new Date(pickedTime), false, new Date(nowTime));
  }, [rule, pickedTime, at, editing, moved, initial.rule, nowTime]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const late = at !== null && !rule && at <= new Date() && (moved || !editing);
    const found = {
      ...(text.trim() ? {} : { text: "Escribí qué querés recordar." }),
      ...(when.unclear ? { when: UNCLEAR } : {}),
      ...(noDates ? { rule: NO_DATES } : {}),
      ...(at || noDates
        ? late
          ? { time: "Esa hora ya pasó. Elegí otra." }
          : {}
        : { time: "Falta la hora." }),
    };
    setErrors(found);
    if (Object.keys(found).length || !at) {
      focusFirstError(formRef.current, { reduced });
      return;
    }
    setSaving(true);
    try {
      await onSubmit({ text: text.trim(), at, rule });
    } catch {
      setErrors({ save: failed });
      setSaving(false);
    }
  };

  return (
    <form ref={formRef} className="y-agenda-form" onSubmit={submit} noValidate>
      <p className="y-agenda-preview" aria-live="polite">
        {noDates
          ? NO_DATES
          : [
              text.trim() || "Sin texto",
              at ? formatWhen(at, now) : "elegí la hora",
              rule && repeatLabel(rule),
            ]
              .filter(Boolean)
              .join(" · ")}
      </p>
      <Input
        label="Qué"
        value={text}
        maxLength={1000}
        autoComplete="off"
        error={errors.text}
        onChange={(e) => setText(e.target.value)}
      />
      <WhenField
        value={when}
        now={now}
        error={errors.when}
        timeError={errors.time}
        onChange={setWhen}
      />
      <RepeatField
        value={rule}
        onChange={setRule}
        start={at ?? when.day}
        now={now}
        error={noDates ? errors.rule : null}
      />
      {errors.save ? (
        <p className="y-field-error" role="alert">
          {errors.save}
        </p>
      ) : null}
      <div className="y-agenda-form-foot">
        <Button disabled={saving} onClick={onCancel}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          state={saving ? "loading" : "idle"}
          loadingText="Guardando…"
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
