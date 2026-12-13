"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { fetchEvents, useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { patchReminder, useReminders } from "@ynara/core/features/reminders";
import type { AgendaEvent, ReminderOut } from "@ynara/shared-schemas";
import { useMemo } from "react";
import { type DayEvent, type DayReminder, toDayEvents, toDayReminders } from "./day";
import { addDays, isoLocal } from "./time";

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
export function useDayReminders() {
  const query = useReminders();
  const reminders = useMemo<DayReminder[]>(
    () => (query.data ? toDayReminders(query.data) : []),
    [query.data],
  );
  return { ...query, reminders };
}

/**
 * Cierra o reabre un recordatorio desde el hilo (`PATCH`, `done` / `pending`), con el
 * cambio optimista en la lista: el nodo responde al toque y, si falla, vuelve.
 */
export function useSetReminderDone() {
  const queryClient = useQueryClient();
  const key = qk.reminders.all();
  return useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) =>
      patchReminder(id, { status: done ? "done" : "pending" }),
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
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}
