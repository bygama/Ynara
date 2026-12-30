"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AccountDeleteRequest,
  AccountDeleteRequestSchema,
  type AccountExport,
  AccountExportSchema,
  type DeleteChallengeOut,
  DeleteChallengeOutSchema,
  type PasswordChallengeOut,
  type PasswordChangeRequest,
  type PasswordSetRequest,
  type PreferencesPatch,
  PreferencesPatchSchema,
  type UserOut,
  UserOutSchema,
  type UserUpdate,
  UserUpdateSchema,
} from "@ynara/shared-schemas";
import { ApiError, api, SessionChangedError } from "../../api";
import { qk } from "../../query-keys";
import {
  changePassword,
  requestPasswordChallenge,
  revokeOtherSessions,
  setPassword,
} from "../auth/api";
import type { TokenResponse } from "../auth/schemas";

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
 * Cambia ajustes de «Vos» (`PATCH /v1/users/me` con `preferences`). El servidor
 * los MERGEA sobre lo guardado: cambia solo lo que viene (`a11y` campo por campo)
 * y `null` es «no tocar». Valida antes de salir (sin claves de más; `voice_speed`
 * de 0.8 a 1.3).
 */
export async function updatePreferences(patch: PreferencesPatch): Promise<UserOut> {
  const raw = await api.patch<unknown>("/v1/users/me", {
    preferences: PreferencesPatchSchema.parse(patch),
  });
  return UserOutSchema.parse(raw);
}

/**
 * Los ajustes que viajan con la cuenta (tema, letra, contraste, movimiento, manos
 * libres, leer respuestas, velocidad de la voz, pausar la memoria). Deja el
 * `UserOut` nuevo en `me` en el acto y además lo invalida.
 */
export function useUpdatePreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updatePreferences,
    onSuccess: (user) => {
      queryClient.setQueryData(qk.profile.me(), user);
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

/** El `nonce` vale 5 minutos en el backend. */
export const DELETE_CHALLENGE_TTL_MS = 5 * 60_000;
/** Edad a partir de la cual conviene pedir otro, antes de que venza. */
export const DELETE_CHALLENGE_REFRESH_MS = 4 * 60_000;

/**
 * Desafío para confirmar el borrado con Google (`POST /v1/users/me/delete-challenge`,
 * ADR-032 D6). Devuelve el `nonce` que la web le pasa a Google al pedir el ID token.
 *
 * Es un POST con efecto (cada pedido reemplaza al desafío anterior), modelado como query
 * para que el `nonce` viva mientras se muestra la confirmación. Sin cache entre usos:
 * cada montaje pide uno nuevo (`staleTime: 0`) y al desmontarse se descarta (`gcTime: 0`),
 * así que quien lo usa tiene que montarlo solo mientras la confirmación está a la vista.
 *
 * No se renueva solo: cada pedido invalida el anterior, y renovarlo con el popup de Google
 * abierto haría fallar el token que está por llegar. Quien lo usa decide cuándo pedir otro
 * (`refetch()`), según la edad del `nonce` (`dataUpdatedAt`) y después de un borrado
 * fallido, porque el desafío pudo haberse gastado.
 *
 * Solo para una cuenta sin contraseña unida a Google: las demás reciben 403. Sin
 * `GOOGLE_CLIENT_ID` en el backend, o sin Redis, 503.
 */
export function useDeleteChallenge(options: { enabled: boolean }) {
  return useQuery({
    queryKey: qk.profile.deleteChallenge(),
    queryFn: async (): Promise<DeleteChallengeOut> =>
      DeleteChallengeOutSchema.parse(await api.post<unknown>("/v1/users/me/delete-challenge", {})),
    enabled: options.enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: retryChallenge,
  });
}

/** Una vez más, salvo que haya cambiado la cuenta: el desafío sería de la otra. */
export const retryChallenge = (failures: number, error: Error): boolean =>
  !(error instanceof SessionChangedError) && failures < 1;

/**
 * Guarda en el store de la app los tokens nuevos de esta sesión. Es obligatorio: los de antes
 * dejaron de valer, y sin guardarlos el próximo pedido cierra la sesión.
 */
export type SessionTokensOptions = { saveTokens: (tokens: TokenResponse) => void };

/**
 * Cambia la contraseña (`changePassword`) y guarda los tokens nuevos antes de nada más. Las
 * otras sesiones se cierran. `gcTime: 0` como en `useDeleteAccount`: las `variables` llevan las
 * contraseñas. El resultado es `void` a propósito: los tokens no quedan en el estado de React.
 */
export function useChangePassword({ saveTokens }: SessionTokensOptions) {
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: PasswordChangeRequest): Promise<void> => {
      saveTokens(await changePassword(input));
    },
  });
}

/**
 * Crea la contraseña de una cuenta que entra con Google (`setPassword`). Como
 * `useChangePassword`, y además refresca `me`: `has_password` pasa a `true`.
 */
export function useSetPassword({ saveTokens }: SessionTokensOptions) {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: PasswordSetRequest): Promise<void> => {
      saveTokens(await setPassword(input));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.profile.me() });
    },
  });
}

/**
 * El desafío para confirmar `useSetPassword` con Google. Mismo trato que `useDeleteChallenge`
 * (mismas edades del `nonce`, sin cache entre usos y sin renovarse solo): montarlo solo mientras
 * el paso está a la vista.
 */
export function usePasswordChallenge(options: { enabled: boolean }) {
  return useQuery({
    queryKey: qk.profile.passwordChallenge(),
    queryFn: (): Promise<PasswordChallengeOut> => requestPasswordChallenge(),
    enabled: options.enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: retryChallenge,
  });
}

/**
 * Cierra la sesión en los otros dispositivos y guarda los tokens nuevos de esta.
 * `getRefreshToken` lee del store el refresh de ahora, no el del render: el backend lo pide para
 * confirmar que es esta sesión. Sin uno, o si el que hay no sirve, `ApiError` 403.
 */
export function useRevokeOtherSessions({
  saveTokens,
  getRefreshToken,
}: SessionTokensOptions & { getRefreshToken: () => string | null }) {
  return useMutation({
    gcTime: 0,
    mutationFn: async (): Promise<void> => {
      const sent = getRefreshToken();
      if (!sent) throw new ApiError(403, null);
      try {
        saveTokens(await revokeOtherSessions(sent));
      } catch (error) {
        // El cliente pudo renovar la sesión en el medio (access vencido): el que se mandó quedó
        // gastado y el store ya tiene otro. Un solo intento más. Si el otro es de otra cuenta no
        // se llega acá: el cliente contesta `SessionChangedError` y no un 403.
        const current = getRefreshToken();
        const rotated = current !== null && current !== sent;
        if (!(error instanceof ApiError && error.status === 403 && rotated)) throw error;
        saveTokens(await revokeOtherSessions(current));
      }
    },
  });
}

/** Re-exporta los tipos del dominio para los componentes. */
export type { AccountDeleteRequest, AccountExport, DeleteChallengeOut, UserOut, UserUpdate };
