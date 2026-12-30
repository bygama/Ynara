"use client";

import {
  useCreateReminder,
  useDeleteReminder,
  usePatchReminder,
  usePostponeReminder,
} from "@ynara/core/features/reminders";
import type { ReminderOut, ReminderPatch } from "@ynara/shared-schemas";
import { useEffect, useRef, useState } from "react";
import { asksForReminder } from "@/components/frame/reminderMode";
import { Button } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { Row, RowList } from "@/components/kit/Row";
import { useToast } from "@/components/kit/ToastStack";
import { useReturnFocus } from "@/components/kit/useReturnFocus";
import { useToggleReminder } from "./data";
import { type DayReminder, type PostponeOption, postponeOptions, reminderKey } from "./day";
import { parseWhen, titleFrom } from "./parseWhen";
import { ReminderForm, type ReminderValues } from "./ReminderForm";
import { refocus } from "./refocus";
import { capitalize, dayDiff, formatWhen, hhmm, isoLocal, relativeDay } from "./time";
import { useDeferredDelete } from "./useDeferredDelete";

/** Lo que se sabe de uno nuevo antes de escribirlo. */
export type ReminderDraft = { text: string; at: Date };

/**
 * «Recordame pagar la luz mañana a las 10», escrito donde se suma un evento o un pendiente:
 * qué y cuándo (`null` si no lo dice). Con otra cosa, `null`.
 */
export function readReminder(input: string, now: Date): { text: string; at: Date | null } | null {
  const said = input.trim();
  // «Agendame…» pide un evento.
  if (!asksForReminder(said) || /^ag[eé]nd/i.test(said)) return null;
  const rest = said.replace(/^(?:haceme\s+acordar|\S+?)(?:[\s,:.]+|$)(?:(?:de|que)\s+)?/i, "");
  const when = parseWhen(rest, now);
  return { text: when.date ? titleFrom(rest, when.used) : capitalize(rest), at: when.date };
}

type Props = {
  reminder: DayReminder | null;
  /** Uno nuevo: la hoja abre con el formulario. */
  draft: ReminderDraft | null;
  /** Las filas como vienen del backend: dicen si al otro día ya le toca repetirse. */
  items: readonly ReminderOut[];
  now: Date;
  onClose: () => void;
  onToggle: (reminder: DayReminder) => void;
  onPostpone: (reminder: DayReminder, to: PostponeOption["id"]) => void;
  /** Guardan y cierran; si falla, rechazan y la hoja lo dice. */
  onCreate: (values: ReminderValues) => Promise<void>;
  onEdit: (target: ReminderOut, values: ReminderValues) => Promise<void>;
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

/** La fila que se edita: la serie entera si se repite, o ella misma. */
const targetOf = (r: DayReminder, items: readonly ReminderOut[]) =>
  items.find((x) => x.id === r.series && x.recurrence) ?? items.find((x) => x.id === r.id) ?? null;

const CREATE_FAILED = "No pude guardarlo. Probá de nuevo en un rato.";

/**
 * La hoja de un recordatorio: crearlo o editarlo a mano, darlo por hecho, pasarlo para más tarde o borrarlo. Posponer
 * mueve solo ese día, también en uno que se repite; una repetición de otro día solo se
 * puede borrar (se da por hecha o se pospone cuando toca).
 */
export function ReminderSheet({
  reminder: open,
  draft,
  items,
  now,
  onClose,
  onToggle,
  onPostpone,
  onCreate,
  onEdit,
  onDelete,
}: Props) {
  // Al cerrar, la hoja sale con lo último que mostró.
  const [prev, setPrev] = useState({ open, draft });
  const [last, setLast] = useState({ r: open, draft });
  const [editing, setEditing] = useState(false);
  // Cada apertura es un formulario nuevo, aunque arranque igual que el anterior.
  const [opened, setOpened] = useState(0);
  const [backRef, armBack] = useReturnFocus<HTMLButtonElement>();
  if (open !== prev.open || draft !== prev.draft) {
    setPrev({ open, draft });
    // Cada apertura arranca en la lectura.
    if (open || draft) {
      setLast({ r: open, draft });
      setEditing(false);
      setOpened(opened + 1);
    }
  }
  const { r } = last;
  const isOpen = open !== null || draft !== null;
  const options = r ? postponeOptions(r, items, now) : [];
  const target = r ? targetOf(r, items) : null;
  if (last.draft || (editing && target)) {
    return (
      <DragSheet
        open={isOpen}
        onClose={onClose}
        title={last.draft ? "Nuevo recordatorio" : "Editar recordatorio"}
        eyebrow={target?.recurrence ? "Los cambios van a todas las fechas de la serie." : undefined}
        className="y-agenda-sheet"
      >
        {last.draft ? (
          <ReminderForm
            key={opened}
            initial={{ ...last.draft, rule: null }}
            now={now}
            submit="Guardar"
            failed={CREATE_FAILED}
            onSubmit={onCreate}
            onCancel={onClose}
          />
        ) : target ? (
          <ReminderForm
            key={`${target.id}@${opened}`}
            initial={{
              text: target.text,
              at: new Date(target.remind_at),
              rule: target.recurrence ?? null,
            }}
            now={now}
            editing
            submit="Guardar"
            failed={CREATE_FAILED}
            onSubmit={(values) => onEdit(target, values)}
            onCancel={() => {
              armBack();
              setEditing(false);
            }}
          />
        ) : null}
      </DragSheet>
    );
  }
  return (
    <DragSheet
      open={isOpen}
      onClose={onClose}
      title={r?.text ?? ""}
      eyebrow={r ? summary(r, now) : undefined}
      className="y-agenda-sheet"
      footer={
        r ? (
          <>
            <Button variant="quiet" className="y-agenda-delete" onClick={() => onDelete(r)}>
              {r.repeats ? "Borrar la serie" : "Borrar"}
            </Button>
            <Button ref={backRef} onClick={() => setEditing(true)}>
              Editar
            </Button>
            {r.ahead ? null : (
              <Button
                variant={r.done ? "ghost" : "primary"}
                onClick={() => {
                  onClose();
                  onToggle(r);
                }}
              >
                {r.done ? "Reabrir" : "Hecho"}
              </Button>
            )}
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
          <RowList aria-labelledby="y-agenda-postpone">
            {options.map((o) => (
              <Row
                key={o.id}
                title={o.label}
                trailing={<span className="y-row-sub y-tnum">{clock(o, r, now)}</span>}
                onClick={() => onPostpone(r, o.id)}
              />
            ))}
          </RowList>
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
  const create = useCreateReminder();
  const patch = usePatchReminder();
  const [reminder, setReminder] = useState<DayReminder | null>(null);
  const [draft, setDraft] = useState<ReminderDraft | null>(null);
  const [created, setCreated] = useState(false);
  const removal = useDeferredDelete<{ id: string }>((r) => remove.mutateAsync(r.id), {
    done: "Recordatorio borrado.",
    failed: "No pude borrar el recordatorio. Volvió a su lugar.",
  });
  const close = () => {
    setReminder(null);
    setDraft(null);
  };
  // Un guardado lento no cierra la hoja de otro: solo la que lo mandó.
  const shown = useRef<object | null>(null);
  useEffect(() => {
    shown.current = draft ?? reminder;
  }, [draft, reminder]);
  /** Guarda; si la hoja sigue siendo la misma la cierra, y si no, el fallo va en un aviso. */
  const settle = async <T,>(work: Promise<T>): Promise<T | null> => {
    const mine = shown.current;
    const same = () => mine !== null && shown.current === mine;
    try {
      const result = await work;
      if (same()) close();
      return result;
    } catch (error) {
      if (same()) throw error;
      toast(CREATE_FAILED, { variant: "error" });
      return null;
    }
  };

  const onCreate = async (v: ReminderValues) => {
    const made = await settle(
      create.mutateAsync({
        text: v.text,
        remind_at: isoLocal(v.at),
        ...(v.rule ? { recurrence: v.rule } : {}),
      }),
    );
    if (!made) return;
    setCreated(true);
    // La hora es la que guardó el backend: con una regla puede correrse a la próxima fecha.
    toast(`Recordatorio para ${formatWhen(new Date(made.remind_at), new Date())}.`, {
      action: {
        label: "Deshacer",
        run: () =>
          remove.mutate(made.id, {
            onError: () => toast("No pude deshacerlo.", { variant: "error" }),
          }),
      },
    });
  };

  /**
   * Volver a una hora que ya pasó no tiene que avisar de nuevo: eso lo hace `postpone`. Una
   * serie no: movería un solo día, y el PATCH ya la lleva a su próxima fecha.
   */
  const undoEdit = async (target: ReminderOut, saved: ReminderOut, undo: ReminderPatch) => {
    const { remind_at, ...others } = undo;
    const silent = remind_at && target.status === "sent" && !target.recurrence;
    const now = silent ? others : undo;
    let at = saved.remind_at;
    if (Object.keys(now).length) {
      at = (await patch.mutateAsync({ id: target.id, patch: now })).remind_at;
    }
    if (silent)
      await postpone.mutateAsync({ id: target.id, remindAt: remind_at, occurrenceAt: at });
  };

  const onEdit = async (target: ReminderOut, v: ReminderValues) => {
    const change: ReminderPatch = {};
    const undo: ReminderPatch = {};
    if (v.text !== target.text) {
      change.text = v.text;
      undo.text = target.text;
    }
    if (v.at.getTime() !== Date.parse(target.remind_at)) {
      change.remind_at = isoLocal(v.at);
      undo.remind_at = target.remind_at;
    }
    if (v.rule !== (target.recurrence ?? null)) {
      change.recurrence = v.rule;
      undo.recurrence = target.recurrence ?? null;
      // Con una regla nueva, el backend lo pasa a la próxima fecha.
      if (v.rule) undo.remind_at = target.remind_at;
    }
    // El backend no reactiva solo uno que ya se dio por hecho: con la hora nueva por delante,
    // sin esto no avisaría.
    if (
      target.status === "done" &&
      (change.recurrence || (change.remind_at && v.at.getTime() > Date.now()))
    ) {
      change.status = "pending";
      undo.status = "done";
    }
    if (!Object.keys(change).length) {
      close();
      return;
    }
    const saved = await settle(patch.mutateAsync({ id: target.id, patch: change }));
    if (!saved) return;
    toast(
      change.remind_at
        ? `Quedó para ${formatWhen(new Date(saved.remind_at), new Date())}.`
        : "Guardado.",
      {
        action: {
          label: "Deshacer",
          run: () =>
            undoEdit(target, saved, undo).catch(() =>
              toast("No pude deshacerlo.", { variant: "error" }),
            ),
        },
      },
    );
  };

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
    /** Abre la hoja para crear uno. */
    add: setDraft,
    /** Ya se creó uno en esta visita. */
    created,
    visible: (list: readonly DayReminder[]) =>
      list.filter((r) => !removal.hidden.has(r.id) && !removal.hidden.has(r.series)),
    sheet: {
      reminder,
      draft,
      items,
      now,
      onClose: close,
      onToggle: toggle,
      onPostpone,
      onCreate,
      onEdit,
      onDelete: (r: DayReminder) => {
        close();
        // Uno que se repite se borra entero; el id de la fila sería solo el de ese día.
        removal.start({ id: r.repeats ? r.series : r.id });
        refocus();
      },
    } satisfies Props,
  };
}
