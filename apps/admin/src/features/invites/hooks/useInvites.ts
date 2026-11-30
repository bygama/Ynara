"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ZodError } from "zod";
import { ApiError, api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import {
  InviteCodeCreate,
  type InviteCodeCreateT,
  InviteCodeList,
  type InviteCodeListT,
  InviteCodeOut,
  type InviteCodeOutT,
} from "../schemas";

/** `GET /v1/admin/invite-codes`: los códigos con su uso. Sin `range` (no es una métrica). */
export function useInvites() {
  return useQuery<InviteCodeListT>({
    queryKey: qk.admin.invites(),
    queryFn: async () => InviteCodeList.parse(await api.get<unknown>("/v1/admin/invite-codes")),
  });
}

/** `POST /v1/admin/invite-codes`: crea un código y refresca el listado. */
export function useCreateInvite() {
  const queryClient = useQueryClient();
  return useMutation<InviteCodeOutT, unknown, InviteCodeCreateT>({
    mutationFn: async (input) => {
      const body = InviteCodeCreate.parse(input);
      return InviteCodeOut.parse(await api.post<unknown>("/v1/admin/invite-codes", body));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.admin.invites() }),
  });
}

/** `DELETE /v1/admin/invite-codes/{id}`: baja lógica (idempotente) y refresca el listado. */
export function useDeactivateInvite() {
  const queryClient = useQueryClient();
  return useMutation<void, unknown, string>({
    mutationFn: async (id) => {
      await api.delete(`/v1/admin/invite-codes/${encodeURIComponent(id)}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.admin.invites() }),
  });
}

/** Copy neutro por status para el alta (no repite nada del backend). */
export function createInviteErrorCopy(error: unknown): string {
  // La validación local (Zod) corta antes del request: su mensaje ya dice qué corregir.
  if (error instanceof ZodError) return error.issues[0]?.message ?? "Revisá los datos.";
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 409) return "Ese código ya existe. Elegí otro o dejalo vacío para generar uno.";
  if (status === 422)
    return "Revisá los datos: el cupo va de 1 a 10.000 y el vencimiento a futuro.";
  if (status === 401) return "Tu sesión de admin venció. Volvé a entrar.";
  return "No pudimos crear el código. Reintentá en un momento.";
}
