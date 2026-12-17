"use client";

import { useMutation } from "@tanstack/react-query";
import {
  type AdminPlanIn,
  AdminPlanInSchema,
  type AdminPlanOut,
  AdminPlanOutSchema,
} from "@ynara/shared-schemas";
import { ZodError } from "zod";
import { ApiError, api } from "@/lib/api";

/**
 * `PATCH /v1/admin/users/plan` (ADR-043): da Premium a una cuenta hasta una fecha, o lo
 * quita (`premium_until: null`). La respuesta es solo el plan que quedó; el backend
 * deja el rastro en `admin_audit` con el id opaco, nunca con el mail.
 */
export function useGrantPremium() {
  return useMutation<AdminPlanOut, unknown, AdminPlanIn>({
    mutationFn: async (input) => {
      const body = AdminPlanInSchema.parse(input);
      return AdminPlanOutSchema.parse(await api.patch<unknown>("/v1/admin/users/plan", body));
    },
  });
}

/** `YYYY-MM-DD` del input de fecha → fin de ese día en la hora local, como ISO con zona. */
export function endOfLocalDay(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}

/** Copy neutro por status (no repite nada del backend). */
export function grantPremiumErrorCopy(error: unknown): string {
  if (error instanceof ZodError) return error.issues[0]?.message ?? "Revisá los datos.";
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 404) return "No hay ninguna cuenta con ese mail.";
  if (status === 422) return "Revisá el mail y la fecha.";
  if (status === 401) return "Tu sesión de admin venció. Volvé a entrar.";
  return "No pudimos cambiar el plan. Reintentá en un momento.";
}
