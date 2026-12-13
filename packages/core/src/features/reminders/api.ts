"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type ReminderOut,
  ReminderOutSchema,
  type ReminderPatch,
  ReminderPatchSchema,
} from "@ynara/shared-schemas";
import { api } from "../../api";
import { qk } from "../../query-keys";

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
 * Al asentarse invalida `qk.reminders.all()`: todavía no hay `useReminders` que la
 * lea, pero la clave queda lista para la lista de Hoy. Ojo: deshacer un `done` cuya
 * hora ya pasó vuelve como `sent`, no como `pending` (el backend no lo re-despacha).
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

export type { ReminderOut, ReminderPatch };
