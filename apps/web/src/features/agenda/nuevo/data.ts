"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { ApiError, api } from "@ynara/core/api";
import { fetchEvents, useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { patchReminder } from "@ynara/core/features/reminders";
import { type AgendaEvent, type ReminderOut, ReminderOutSchema } from "@ynara/shared-schemas";
import { useMemo } from "react";
import { z } from "zod";
import { type DayEvent, type DayReminder, toDayEvents, toDayReminders } from "./day";
import { addDays, isoLocal } from "./time";

/**
 * Datos de Hoy y Agenda del diseño nuevo. Lo que falta en `@ynara/core` (la lista de
 * recordatorios y el borrado de un evento por id con `keepalive`) va acá, sobre el
 * mismo cliente y las mismas claves de cache, para que las invalidaciones de core
 * (`usePatchReminder`, `useCreateEvent`) también refresquen esto.
 */

/**
 * Los eventos de `days` días desde las 00:00 de `from`, con las series ya expandidas.
 * `from` tiene que ser estable (una medianoche): es parte de la clave del cache.
 */
export function useDayEvents(from: Date, days: number) {
  const range = useMemo(
    () => ({ from: isoLocal(from), to: isoLocal(addDays(from, days)) }),
    [from, days],
  );
  const query = useEvents(range);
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

const RemindersResponseSchema = z.object({
  items: z.array(ReminderOutSchema),
  total: z.number().int().nonnegative(),
});

/** Tope de recordatorios por pedido (el máximo del backend). */
export const REMINDERS_PAGE = 200;

/**
 * Los recordatorios que importan para Hoy y Agenda. El backend los ordena por
 * `remind_at` ascendente y sin filtrar: con más de 200, la primera página son los
 * más viejos. Si no entraron todos, se pide la última página (los más nuevos, que
 * son los de hoy y los que vienen).
 */
export async function fetchReminders(): Promise<ReminderOut[]> {
  const page = (offset: number) =>
    api
      .get<unknown>(`/v1/reminders?limit=${REMINDERS_PAGE}&offset=${offset}`)
      .then((raw) => RemindersResponseSchema.parse(raw));
  const first = await page(0);
  if (first.total <= first.items.length) return first.items;
  return (await page(Math.max(0, first.total - REMINDERS_PAGE))).items;
}

/** Los recordatorios (`GET /v1/reminders`), en la clave que invalida `usePatchReminder`. */
export function useReminders() {
  const query = useQuery({ queryKey: qk.reminders.all(), queryFn: fetchReminders });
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

/** Borra un evento por id. Un 404 cuenta como borrado (ya no estaba). `keepalive`: sobrevive al cierre. */
export async function deleteEvent(id: string): Promise<void> {
  try {
    await api.delete<void>(`/v1/events/${encodeURIComponent(id)}`, { keepalive: true });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
}

/** `deleteEvent` como mutación: al asentarse refresca la Agenda (y lo que cuelga de ella). */
export function useDeleteEventById() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteEvent,
    // Borrado, sale ya de todas las listas (con y sin rango): si no, al terminar la
    // ventana de deshacer volvería a verse hasta el próximo refetch.
    onSuccess: (_void, id) => {
      queryClient.setQueriesData<AgendaEvent[]>({ queryKey: qk.agenda.all() }, (list) =>
        list?.filter((e) => e.id !== id),
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.agenda.all() }),
  });
}
