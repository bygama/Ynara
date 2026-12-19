"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { fetchEvents, useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { patchReminder, useReminders } from "@ynara/core/features/reminders";
import type { AgendaEvent, ReminderOut } from "@ynara/shared-schemas";
import { useMemo, useRef } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { type DayEvent, type DayReminder, reminderKey, toDayEvents, toDayReminders } from "./day";
import { addDays, dayDiff, isoLocal, startOfDay } from "./time";

/**
 * Datos de Hoy y Agenda del diseño nuevo, sobre los hooks de `@ynara/core`: acá solo
 * va lo que es de estas pantallas (expandir las series del rango, pasar a la forma
 * del hilo y cerrar un recordatorio con el cambio optimista).
 */

/**
 * Los eventos de `days` días desde las 00:00 de `from`, con las series ya expandidas.
 * `from` tiene que ser estable (una medianoche): es parte de la clave del cache. Al
 * cambiar de rango, mientras llega el nuevo, se queda lo anterior
 * (`keepPreviousData`): la pantalla no se vacía. En ese rato `isPlaceholderData` es
 * `true` y los eventos todavía son del rango anterior.
 */
export function useDayEvents(from: Date, days: number) {
  const range = useMemo(
    () => ({ from: isoLocal(from), to: isoLocal(addDays(from, days)) }),
    [from, days],
  );
  const query = useEvents(range, { placeholderData: keepPreviousData });
  const events = useMemo<DayEvent[]>(
    () => (query.data ? toDayEvents(expandAll(query.data, range)) : []),
    [query.data, range],
  );
  return { ...query, events };
}

/** Todos los eventos, sin rango: solo para encontrar el de un enlace (`?evento=`). */
export function useEventById(id: string | null) {
  return useQuery({
    queryKey: qk.agenda.all(),
    queryFn: () => fetchEvents(),
    enabled: id !== null,
    select: (items: AgendaEvent[]) => items.find((e) => e.id === id) ?? null,
  });
}

/** Los recordatorios de `useReminders` (core), en la forma del hilo. */
export function useDayReminders(now: Date) {
  const query = useReminders();
  const today = startOfDay(now).getTime();
  const reminders = useMemo<DayReminder[]>(
    () => (query.data ? toDayReminders(query.data, new Date(today)) : []),
    [query.data, today],
  );
  return { ...query, reminders };
}

/**
 * Cierra o reabre un recordatorio desde el hilo (`PATCH`, `done` / `pending`), con el
 * cambio optimista en la lista: el nodo responde al toque y, si falla, vuelve.
 */
type SetDone = { id: string; done: boolean; occurrenceAt?: string };

function useSetReminderDone() {
  const queryClient = useQueryClient();
  const key = qk.reminders.all();
  return useMutation({
    /** `occurrenceAt`: en uno que se repite, la fecha que se ve (la serie pudo avanzar). */
    mutationFn: ({ id, done, occurrenceAt }: SetDone) =>
      patchReminder(id, { status: done ? "done" : "pending", occurrence_at: occurrenceAt }),
    onMutate: async ({ id, done }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ReminderOut[]>(key);
      queryClient.setQueryData<ReminderOut[]>(key, (curr) =>
        curr?.map((r) => (r.id === id ? { ...r, status: done ? "done" : "pending" } : r)),
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    // Sin esperar la lista nueva: «Deshacer» necesita solo la respuesta del cierre.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

/**
 * Tocar un recordatorio en el hilo: lo da por hecho, con «Deshacer» en el aviso, o lo
 * reabre. Al cerrar uno que se repite, el backend deja el día en otra fila, con otro id:
 * reabrirlo destacha ya, y el pedido sale con ese id apenas llega.
 */
export function useToggleReminder() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { mutate, mutateAsync } = useSetReminderDone();
  const closing = useRef(new Map<string, Promise<ReminderOut | null>>());

  const reopen = async (r: DayReminder) => {
    const row = reminderKey(r);
    const closed = r.repeats ? closing.current.get(row) : undefined;
    if (!closed) {
      mutate({ id: r.id, done: false });
      return;
    }
    // Cancelar una lista en vuelo devuelve el caché a como estaba: antes del cambio, no después.
    await queryClient.cancelQueries({ queryKey: qk.reminders.all() });
    const isRow = (x: ReminderOut) =>
      (x.series_id ?? x.id) === r.series && Date.parse(x.remind_at) === r.at.getTime();
    queryClient.setQueryData<ReminderOut[]>(qk.reminders.all(), (curr) =>
      curr?.map((x) => (isRow(x) ? { ...x, status: "pending" } : x)),
    );
    const day = await closed;
    // Sin `day` el cierre falló y la fila ya volvió sola; si hay otro cierre, ese manda.
    if (day && closing.current.get(row) === closed) mutate({ id: day.id, done: false });
  };

  return (r: DayReminder) => {
    if (r.done) {
      void reopen(r);
      return;
    }
    const row = reminderKey(r);
    closing.current.set(
      row,
      mutateAsync({
        id: r.id,
        done: true,
        ...(r.repeats ? { occurrenceAt: r.at.toISOString() } : {}),
      }).catch(() => {
        closing.current.delete(row);
        notice.close();
        toast("No pude marcarlo como hecho. Probá de nuevo.", { variant: "error" });
        return null;
      }),
    );
    const today = dayDiff(r.at, new Date()) === 0;
    const notice = toast(r.repeats && today ? "Hecho por hoy." : "Listo, recordatorio hecho.", {
      action: { label: "Deshacer", run: () => void reopen(r) },
    });
  };
}
