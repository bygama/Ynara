"use client";

import { type UseQueryResult, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ReminderCreate,
  ReminderCreateSchema,
  type ReminderOut,
  ReminderOutSchema,
  type ReminderPatch,
  ReminderPatchSchema,
  ReminderPostponeSchema,
  type RemindersResponse,
  RemindersResponseSchema,
} from "@ynara/shared-schemas";
import { api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Tope de recordatorios por pedido: el máximo que acepta `GET /v1/reminders`
 * (`limit` de 1 a 200; sin `limit` corta en 100).
 */
export const REMINDERS_PAGE_LIMIT = 200;

/** La ruta de una página de `GET /v1/reminders`. */
export function remindersPath(offset = 0): string {
  const params = new URLSearchParams({
    limit: String(REMINDERS_PAGE_LIMIT),
    offset: String(offset),
  });
  return `/v1/reminders?${params.toString()}`;
}

async function fetchRemindersPage(offset: number): Promise<RemindersResponse> {
  const raw = await api.get<unknown>(remindersPath(offset));
  return RemindersResponseSchema.parse(raw);
}

/**
 * Los recordatorios que importan para Hoy y Agenda. El backend los ordena por
 * `remind_at` ascendente, sin filtrar por fecha, y corta en `REMINDERS_PAGE_LIMIT`:
 * con más de 200, la primera página son los más viejos. Si no entraron todos
 * (`total > items.length`), se pide la última ventana (`offset = total - 200`): los
 * más nuevos, que son los de hoy y los que vienen. Lo de antes queda afuera.
 *
 * Ojo: en ese caso son dos `GET` (tres como mucho), y todos cuentan para el
 * rate-limit de recordatorios. Entre uno y otro el `total` puede moverse (alguien
 * crea o borra uno): si el segundo trae otro `total`, la ventana se recalcula una
 * vez con ese. El `Math.max(0, …)` cuida que el `offset` nunca quede negativo.
 */
export async function fetchReminders(): Promise<ReminderOut[]> {
  const first = await fetchRemindersPage(0);
  if (first.total <= first.items.length) return first.items;
  const windowFor = (total: number) => Math.max(0, total - REMINDERS_PAGE_LIMIT);
  const last = await fetchRemindersPage(windowFor(first.total));
  if (last.total === first.total) return last.items;
  return (await fetchRemindersPage(windowFor(last.total))).items;
}

/**
 * La lista de recordatorios (`GET /v1/reminders`, ver `fetchReminders`), en
 * `qk.reminders.all()`: la misma clave que invalida `usePatchReminder`.
 */
export function useReminders(): UseQueryResult<ReminderOut[]> {
  return useQuery({ queryKey: qk.reminders.all(), queryFn: fetchReminders });
}

/**
 * Crea un recordatorio a mano (`POST /v1/reminders`), siempre uno nuevo aunque sea igual a
 * otro. Uno que se repite puede volver con otro `remind_at`: la primera fecha de la regla.
 */
export async function createReminder(body: ReminderCreate): Promise<ReminderOut> {
  const raw = await api.post<unknown>("/v1/reminders", ReminderCreateSchema.parse(body));
  return ReminderOutSchema.parse(raw);
}

export function useCreateReminder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createReminder,
    // Espera la lista nueva: el aviso sale con la fila ya en su lugar.
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.reminders.all() }),
  });
}

/**
 * Cambio parcial de un recordatorio (`PATCH /v1/reminders/{id}`). Lo de la
 * pantalla: cerrarlo (`status: "done"`) y deshacerlo (`"pending"`); también
 * acepta `cancelled`, `text` y `remind_at`. `sent` es solo del scheduler: no
 * valida. Devuelve el `ReminderOut`.
 */
export async function patchReminder(id: string, patch: ReminderPatch): Promise<ReminderOut> {
  const body = ReminderPatchSchema.parse(patch);
  const raw = await api.patch<unknown>(`/v1/reminders/${encodeURIComponent(id)}`, body);
  return ReminderOutSchema.parse(raw);
}

/**
 * Tocar un recordatorio para cerrarlo, con deshacer (otro `PATCH` a `pending`).
 * Al asentarse invalida `qk.reminders.all()`, la clave de `useReminders`. Ojo:
 * deshacer un `done` cuya hora ya pasó vuelve como `sent`, no como `pending` (el
 * backend no lo re-despacha). Uno que se repite devuelve la fila de ese día, con otro
 * `id`: es el que hay que usar para deshacer.
 */
export function usePatchReminder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ReminderPatch }) => patchReminder(id, patch),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: qk.reminders.all() });
    },
  });
}

type PostponeVars = { id: string; remindAt: string; occurrenceAt: string };

/**
 * Pasa un recordatorio a otra hora (`POST /v1/reminders/{id}/postpone`). De uno que se
 * repite mueve solo el día `occurrenceAt` (la hora que se ve en pantalla) y devuelve su fila, con otro `id`: es el que hay que usar para
 * deshacer (volver a la hora de antes; si ya pasó, no avisa de nuevo). Nunca con
 * `patchReminder`: ahí `remind_at` cambia la hora de todos los días.
 */
export async function postponeReminder({
  id,
  remindAt,
  occurrenceAt,
}: PostponeVars): Promise<ReminderOut> {
  const body = ReminderPostponeSchema.parse({ remind_at: remindAt, occurrence_at: occurrenceAt });
  const raw = await api.post<unknown>(`/v1/reminders/${encodeURIComponent(id)}/postpone`, body);
  return ReminderOutSchema.parse(raw);
}

export function usePostponeReminder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: postponeReminder,
    // Espera la lista nueva: el aviso sale con la fila ya en su lugar.
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.reminders.all() }),
  });
}

/** Borra un recordatorio (`DELETE /v1/reminders/{id}`); con el id de una serie, todos sus días. */
export async function deleteReminder(id: string): Promise<void> {
  await api.delete(`/v1/reminders/${encodeURIComponent(id)}`);
}

export function useDeleteReminder() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: deleteReminder,
    onSuccess: (_void, id) => {
      queryClient.setQueryData<ReminderOut[]>(qk.reminders.all(), (list) =>
        list?.filter((r) => r.id !== id && r.series_id !== id),
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: qk.reminders.all() });
    },
  });
}

export type { ReminderCreate, ReminderOut, ReminderPatch, RemindersResponse };
