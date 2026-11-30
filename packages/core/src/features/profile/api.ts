"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AccountDeleteRequest,
  AccountDeleteRequestSchema,
  type AccountExport,
  AccountExportSchema,
  type UserOut,
  UserOutSchema,
  type UserUpdate,
  UserUpdateSchema,
} from "@ynara/shared-schemas";
import { api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Hooks de **perfil** (tab Tú), compartidos web + mobile (ADR-012). El perfil
 * persistente del cliente vive en el user store de cada app (zustand); estos
 * hooks cablean los endpoints reales `GET /v1/auth/me` (lectura) y
 * `PATCH /v1/users/me` (update). La vista reconcilia el store con el `UserOut`.
 */

/**
 * Query del perfil propio (`GET /v1/auth/me`) → `UserOut` (incluye
 * `preferences` + `retention_sensitive_days` reales). Fuente para hidratar la tab
 * Tú (G3): chau retención clavada en 365. `enabled` lo controla el caller según
 * su estado de sesión (sin token el endpoint da 401, no tiene sentido pedirlo).
 * `staleTime` generoso: el perfil cambia poco; tras un `PATCH` el caller invalida
 * `qk.profile.me()` para refrescar.
 */
export function useMe(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: qk.profile.me(),
    queryFn: async (): Promise<UserOut> =>
      UserOutSchema.parse(await api.get<unknown>("/v1/auth/me")),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
  });
}

/**
 * Update parcial del perfil (`PATCH /v1/users/me`). Valida el body con Zod antes
 * de salir (display_name del onboarding, retention 30..365). Es una mutation sin
 * cache propia: no hay query "me" en core (el estado vive en el store de la app),
 * así que el caller usa el `UserOut` devuelto para actualizar su store.
 */
export function useUpdateMe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (update: UserUpdate): Promise<UserOut> => {
      const body = UserUpdateSchema.parse(update);
      const raw = await api.patch<unknown>("/v1/users/me", body);
      return UserOutSchema.parse(raw);
    },
    // Invalida `me` por default: cualquier caller refresca el perfil sin tener que
    // acordarse (pit-of-failure que marcó la auditoría). Un caller puede sumar su
    // propio `onSuccess` en `.mutate()`; react-query corre ambos.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.profile.me() });
    },
  });
}

/**
 * Resultado del export de la cuenta. `raw` es el JSON tal cual lo mandó el backend
 * y es lo que va al archivo: `parsed` pasó por Zod, que descarta claves no
 * declaradas y rellena defaults, así que guardarlo podría recortar los datos de la
 * persona si el backend suma un campo antes que el mirror. `parsed` queda para el
 * caller que quiera leer algo tipado (conteos, fechas).
 */
export type AccountExportResult = {
  parsed: AccountExport;
  raw: unknown;
};

/**
 * Export completo de la cuenta (`GET /v1/users/me/export`): perfil, memoria,
 * sesiones, turnos vivos, agenda, tareas, recordatorios y dispositivos. Mutation
 * (no query), como `useMemoryExport`: se dispara con el click y no se cachea (el
 * backend lo sirve con `Cache-Control: no-store`). Comparte el rate-limit con el
 * export de memoria: un 429 llega como `ApiError` con `headers` (para el
 * `Retry-After`, si el browser lo deja leer).
 */
export function useAccountExport() {
  return useMutation({
    mutationFn: async (): Promise<AccountExportResult> => {
      const raw = await api.get<unknown>("/v1/users/me/export");
      return { parsed: AccountExportSchema.parse(raw), raw };
    },
  });
}

/**
 * Borrado de la cuenta (`DELETE /v1/users/me`), confirmado con la contraseña actual.
 * El backend borra todo (cuenta, memoria, conversaciones, agenda, tareas,
 * recordatorios, dispositivos) y revoca la sesión actual; responde 204 sin cuerpo.
 * Los errores llegan como `ApiError`: 403 si la contraseña no coincide (no 401, que el
 * cliente trataría como sesión vencida) y 429 con `Retry-After` al pasar el techo de
 * intentos. Sin `onSuccess` propio: tras el 204 el caller limpia la sesión local, y esa
 * limpieza es de cada app.
 *
 * `gcTime: 0`: las `variables` de la mutation llevan la contraseña. Con el default
 * (5 min) la mutation seguiría en el `MutationCache` después del `reset()` o del
 * unmount; así se descarta apenas no tiene observer.
 */
export function useDeleteAccount() {
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: AccountDeleteRequest): Promise<void> => {
      const body = AccountDeleteRequestSchema.parse(input);
      await api.delete<unknown>("/v1/users/me", { body });
    },
  });
}

/** Re-exporta los tipos del dominio para los componentes. */
export type { AccountDeleteRequest, AccountExport, UserOut, UserUpdate };
