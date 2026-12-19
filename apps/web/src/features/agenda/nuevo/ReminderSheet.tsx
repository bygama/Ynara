"use client";

import { useDeleteReminder, usePostponeReminder } from "@ynara/core/features/reminders";
import type { ReminderOut } from "@ynara/shared-schemas";
import { useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { useToast } from "@/components/kit/ToastStack";
import { cn } from "@/lib/cn";
import { useToggleReminder } from "./data";
import { type DayReminder, type PostponeOption, postponeOptions, reminderKey } from "./day";
import { capitalize, dayDiff, hhmm, isoLocal, relativeDay } from "./time";
import { useDeferredDelete } from "./useDeferredDelete";

type Props = {
  reminder: DayReminder | null;
  /** Las filas como vienen del backend: dicen si al otro día ya le toca repetirse. */
  items: readonly ReminderOut[];
  now: Date;
  onClose: () => void;
  onToggle: (reminder: DayReminder) => void;
  onPostpone: (reminder: DayReminder, to: PostponeOption["id"]) => void;
  /** Borrar con deshacer (la ventana la maneja quien abre la hoja). */
  onDelete: (reminder: DayReminder) => void;
};

/** «Hoy, 18:00. Todos los días. Hecho». */
const summary = (r: DayReminder, now: Date) =>
  [
    `${capitalize(relativeDay(r.at, now))}, ${hhmm(r.at)}`,
    r.repeats && capitalize(r.repeats),
    r.done && "Hecho",
  ]
    .filter(Boolean)
    .join(". ");

/** La hora que resulta; el día, solo si cambia y la opción no lo dice. */
const clock = (o: PostponeOption, r: DayReminder, now: Date) =>
  o.id === "dia" || dayDiff(o.at, r.at) === 0
    ? hhmm(o.at)
    : `${capitalize(relativeDay(o.at, now))}, ${hhmm(o.at)}`;

/** Lo que tarda la hoja en salir: hasta ahí, el resto de la pantalla no recibe el foco. */
const SHEET_EXIT_MS = 400;

/**
 * La fila que abrió la hoja se movió o se fue: el foco, si quedó suelto, va a la nueva o a
 * la primera del hilo.
 */
function refocus(row?: string) {
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-reminder]")];
    const target =
      rows.find((el) => el.dataset.reminder === row) ??
      document.querySelector<HTMLElement>(".y-agenda-hilo button");
    target?.focus({ preventScroll: true });
  }, SHEET_EXIT_MS);
}

/**
 * La hoja de un recordatorio: darlo por hecho, pasarlo para más tarde o borrarlo. Posponer
 * mueve solo ese día, también en uno que se repite; una repetición de otro día solo se
 * puede borrar (se da por hecha o se pospone cuando toca).
 */
export function ReminderSheet({
  reminder: open,
  items,
  now,
  onClose,
  onToggle,
  onPostpone,
  onDelete,
}: Props) {
  // Al cerrar, la hoja sale con lo último que mostró.
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const r = open ?? last;
  const options = r ? postponeOptions(r, items, now) : [];
  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title={r?.text ?? ""}
      eyebrow={r ? summary(r, now) : undefined}
      className="y-agenda-sheet"
      footer={
        r ? (
          <>
            <button
              type="button"
              className="y-btn y-btn-quiet y-agenda-delete"
              onClick={() => onDelete(r)}
            >
              {r.repeats ? "Borrar la serie" : "Borrar"}
            </button>
            <button
              type="button"
              className={cn("y-btn", r.ahead || r.done ? "y-btn-ghost" : "y-btn-primary")}
              onClick={() => {
                onClose();
                if (!r.ahead) onToggle(r);
              }}
            >
              {r.ahead ? "Cerrar" : r.done ? "Marcar como pendiente" : "Hecho"}
            </button>
          </>
        ) : null
      }
    >
      {r && options.length ? (
        <section aria-labelledby="y-agenda-postpone">
          <h3 id="y-agenda-postpone" className="y-agenda-postpone-title">
            {!r.repeats
              ? "Posponer"
              : dayDiff(r.at, now) === 0
                ? "Posponer solo hoy"
                : "Posponer solo este día"}
          </h3>
          <div className="y-rows">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                className="y-row y-agenda-postpone-row"
                onClick={() => onPostpone(r, o.id)}
              >
                <span className="y-row-title">{o.label}</span>
                <span className="y-row-sub y-tnum">{clock(o, r, now)}</span>
              </button>
            ))}
          </div>
        </section>
      ) : r?.ahead ? (
        <p className="y-row-sub">Vas a poder posponerlo o darlo por hecho cuando llegue el día.</p>
      ) : null}
    </DragSheet>
  );
}

/**
 * La hoja con todo lo que hace, para Hoy y Agenda: `open` la abre, `sheet` son sus props y
 * `visible` saca de una lista lo que se está borrando.
 */
export function useReminderSheet(items: readonly ReminderOut[], now: Date) {
  const toast = useToast();
  const toggle = useToggleReminder();
  const postpone = usePostponeReminder();
  const remove = useDeleteReminder();
  const [reminder, setReminder] = useState<DayReminder | null>(null);
  const removal = useDeferredDelete<{ id: string }>((r) => remove.mutateAsync(r.id), {
    done: "Recordatorio borrado.",
    failed: "No pude borrar el recordatorio. Volvió a su lugar.",
  });
  const close = () => setReminder(null);

  const undoPostpone = (id: string, moved: Date, at: Date) =>
    postpone
      .mutateAsync({ id, remindAt: isoLocal(at), occurrenceAt: moved.toISOString() })
      .catch(() => toast("No pude deshacerlo.", { variant: "error" }));

  const onPostpone = (r: DayReminder, to: PostponeOption["id"]) => {
    close();
    // Con la hora de ahora, no la de cuando se abrió la hoja.
    const at = postponeOptions(r, items, new Date()).find((o) => o.id === to)?.at;
    if (!at) return;
    postpone
      .mutateAsync({ id: r.id, remindAt: isoLocal(at), occurrenceAt: r.at.toISOString() })
      .then((day) => {
        const when =
          dayDiff(at, r.at) === 0
            ? `las ${hhmm(at)}`
            : `${relativeDay(at, new Date())} a las ${hhmm(at)}`;
        toast(`Lo pasé para ${when}.`, {
          action: { label: "Deshacer", run: () => void undoPostpone(day.id, at, r.at) },
        });
        // Con la hora que guardó el backend: la de acá puede llevar milisegundos.
        refocus(reminderKey({ ...r, at: new Date(day.remind_at) }));
      })
      .catch(() => toast("No pude posponerlo. Quedó como estaba.", { variant: "error" }));
  };

  return {
    toggle,
    open: setReminder,
    visible: (list: readonly DayReminder[]) =>
      list.filter((r) => !removal.hidden.has(r.id) && !removal.hidden.has(r.series)),
    sheet: {
      reminder,
      items,
      now,
      onClose: close,
      onToggle: toggle,
      onPostpone,
      onDelete: (r: DayReminder) => {
        close();
        // Uno que se repite se borra entero; el id de la fila sería solo el de ese día.
        removal.start({ id: r.repeats ? r.series : r.id });
        refocus();
      },
    } satisfies Props,
  };
}
