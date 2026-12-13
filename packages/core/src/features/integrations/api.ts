"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type GoogleCalendarState, GoogleCalendarStateSchema } from "@ynara/shared-schemas";
import { ApiError, api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Google Calendar de solo lectura (ADR-041), compartido web + mobile. El refresh token
 * nunca llega al cliente: acá solo viaja el código de un solo uso y el estado.
 *
 * `token` es opcional: durante el onboarding la sesión todavía vive en el draft (el user
 * store se llena al final), así que el paso pasa el token explícito, como `submitOnboarding`.
 * Fuera del onboarding no se pasa y vale el token de la sesión.
 */
export type IntegrationAuth = { token?: string | null };

const PATH = "/v1/integrations/google-calendar";

function authInit(token?: string | null): { headers?: Record<string, string> } {
  return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
}

export async function fetchGoogleCalendarState(
  token?: string | null,
): Promise<GoogleCalendarState> {
  const raw = await api.get<unknown>(PATH, authInit(token));
  return GoogleCalendarStateSchema.parse(raw);
}

export async function connectGoogleCalendar(
  code: string,
  token?: string | null,
): Promise<GoogleCalendarState> {
  const raw = await api.post<unknown>(PATH, { code }, authInit(token));
  return GoogleCalendarStateSchema.parse(raw);
}

export async function syncGoogleCalendar(token?: string | null): Promise<GoogleCalendarState> {
  const raw = await api.post<unknown>(`${PATH}/sync`, undefined, authInit(token));
  return GoogleCalendarStateSchema.parse(raw);
}

export async function disconnectGoogleCalendar(token?: string | null): Promise<void> {
  await api.delete<unknown>(PATH, authInit(token));
}

/** Códigos de error de la integración que el cliente distingue. */
export const GOOGLE_CALENDAR_ERROR_CODES = [
  "invalid_code",
  "no_refresh_token",
  "calendar_scope_missing",
  "event_read_only",
] as const;
export type GoogleCalendarErrorCode = (typeof GOOGLE_CALENDAR_ERROR_CODES)[number];

/**
 * El `code` de un error del backend (`{ detail: { code, message } }`), o `null`. Acepta
 * también `{ code }` y un `detail` que es el código solo.
 */
export function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (!body || typeof body !== "object") return null;
  const { detail, code } = body as { detail?: unknown; code?: unknown };
  if (typeof code === "string") return code;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "code" in detail) {
    const inner = (detail as { code: unknown }).code;
    return typeof inner === "string" ? inner : null;
  }
  return null;
}

/** El backend avisó que no obtuvo el refresh token: hay que repetir el pedido con `prompt=consent`. */
export function isNoRefreshTokenError(error: unknown): boolean {
  return (
    error instanceof ApiError && error.status === 400 && apiErrorCode(error) === "no_refresh_token"
  );
}

/** `PATCH`/`DELETE` de un evento importado de Google (409 `event_read_only`). */
export function isEventReadOnlyError(error: unknown): boolean {
  return (
    error instanceof ApiError && error.status === 409 && apiErrorCode(error) === "event_read_only"
  );
}

export const EVENT_READ_ONLY_COPY =
  "Este evento viene de Google Calendar y en Ynara es de solo lectura. Cambialo allá.";

const CONNECT_STATUS_COPY: Record<number, string> = {
  404: "Google Calendar no está disponible ahora.",
  429: "Hubo muchos intentos seguidos. Esperá un rato y probá de nuevo.",
  502: "Google no respondió. Probá de nuevo en un rato.",
};

/** Copy de un fallo al conectar, sincronizar o desconectar, en rioplatense. */
export function googleCalendarErrorMessage(error: unknown): string {
  const code = apiErrorCode(error);
  if (code === "calendar_scope_missing") {
    return "Para traer tu calendario necesito que Google me deje ver tus eventos. Probá de nuevo y dejá el permiso tildado.";
  }
  if (code === "invalid_code" || code === "no_refresh_token") {
    return "No pudimos completar la conexión con Google. Probá de nuevo.";
  }
  if (error instanceof ApiError && error.status === 409) {
    return "Todavía no conectaste tu calendario.";
  }
  if (error instanceof ApiError) {
    const byStatus = CONNECT_STATUS_COPY[error.status];
    if (byStatus) return byStatus;
  }
  return "Algo no anduvo con Google Calendar. Probá de nuevo en un momento.";
}

/** Lo que cambia en la app cuando entran o salen eventos importados. */
function useInvalidateImported() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    queryClient.invalidateQueries({ queryKey: qk.today.tasks() });
    queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
    queryClient.invalidateQueries({ queryKey: qk.today.recap() });
  };
}

/**
 * Estado de la conexión. Sin reintentos: si el backend falla, el paso y la fila no se
 * muestran, y nada bloquea al onboarding.
 */
export function useGoogleCalendarStatus(options: IntegrationAuth & { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: qk.integrations.googleCalendar(),
    queryFn: () => fetchGoogleCalendarState(options.token),
    enabled: options.enabled ?? true,
    retry: false,
    staleTime: 30_000,
  });
}

/** Conecta con el código de Google. Deja el estado nuevo en el cache e invalida eventos y Hoy. */
export function useConnectGoogleCalendar(auth: IntegrationAuth = {}) {
  const queryClient = useQueryClient();
  const invalidateImported = useInvalidateImported();
  return useMutation({
    mutationFn: (code: string) => connectGoogleCalendar(code, auth.token),
    // El código es de un solo uso: un reintento automático daría `invalid_code`.
    retry: false,
    gcTime: 0,
    onSuccess: (state) => {
      queryClient.setQueryData(qk.integrations.googleCalendar(), state);
      invalidateImported();
    },
  });
}

/** Sincroniza a pedido («Actualizar»). */
export function useSyncGoogleCalendar(auth: IntegrationAuth = {}) {
  const queryClient = useQueryClient();
  const invalidateImported = useInvalidateImported();
  return useMutation({
    mutationFn: () => syncGoogleCalendar(auth.token),
    onSuccess: (state) => {
      queryClient.setQueryData(qk.integrations.googleCalendar(), state);
      invalidateImported();
    },
  });
}

/** Desconecta: el backend revoca el acceso y borra los eventos importados. */
export function useDisconnectGoogleCalendar(auth: IntegrationAuth = {}) {
  const queryClient = useQueryClient();
  const invalidateImported = useInvalidateImported();
  return useMutation({
    mutationFn: () => disconnectGoogleCalendar(auth.token),
    onSuccess: () => {
      queryClient.setQueryData<GoogleCalendarState>(qk.integrations.googleCalendar(), (prev) =>
        prev
          ? { ...prev, connected: false, status: null, last_synced_at: null, imported_count: 0 }
          : prev,
      );
      invalidateImported();
    },
  });
}
