"use client";

import { useMutation } from "@tanstack/react-query";
import { ApiError, api } from "@/lib/api";
import { useAdminStore } from "@/stores/admin";
import { MeOut, type MeOutT, TokenOut } from "../schemas";

/**
 * Login admin con Google (ADR-032 D1). Mismo camino que `useLogin`, cambia el paso 1:
 * `POST /v1/auth/google` con el ID token de Google (público, `skipAuth`) devuelve el
 * mismo par de tokens de Ynara; después `GET /v1/auth/me` completa la sesión. El gate
 * admin es el de siempre: si la cuenta no es admin, `/v1/admin/*` la rebota con
 * `?reason=forbidden`.
 *
 * Sin reintentos: el backend marca el ID token como usado antes de resolver la cuenta,
 * así que cada intento sale de un clic nuevo. `gcTime: 0` para que el token no quede en
 * el cache de mutaciones.
 */

const GOOGLE_STATUS_COPY: Record<number, string> = {
  401: "No pudimos validar tu cuenta de Google. Probá de nuevo.",
  403: "Esta cuenta no tiene acceso al panel.",
  404: "El ingreso con Google no está disponible ahora. Entrá con tu mail.",
  429: "Hubo muchos intentos seguidos. Esperá unos minutos y probá de nuevo.",
};

const GOOGLE_LINK_REQUIRES_PASSWORD_COPY =
  "Ya hay una cuenta con este mail. Entrá con tu contraseña.";

const GOOGLE_FALLBACK_COPY = "Algo no anduvo con Google. Probá de nuevo en un momento.";

/** El 409 trae `{ detail: { code } }`: `google_link_requires_password` es el único que importa acá. */
function isLinkRequiresPassword(error: ApiError): boolean {
  const body = error.body;
  if (!body || typeof body !== "object" || !("detail" in body)) return false;
  const detail = (body as { detail: unknown }).detail;
  return (
    !!detail &&
    typeof detail === "object" &&
    "code" in detail &&
    (detail as { code: unknown }).code === "google_link_requires_password"
  );
}

/** Copy para cualquier error del ingreso con Google: nunca el texto crudo del backend. */
export function googleLoginErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409 && isLinkRequiresPassword(error)) {
      return GOOGLE_LINK_REQUIRES_PASSWORD_COPY;
    }
    return GOOGLE_STATUS_COPY[error.status] ?? GOOGLE_FALLBACK_COPY;
  }
  return GOOGLE_FALLBACK_COPY;
}

export function useGoogleLogin() {
  return useMutation<MeOutT, unknown, string>({
    retry: false,
    gcTime: 0,
    mutationFn: async (credential) => {
      const token = TokenOut.parse(
        await api.post<unknown>("/v1/auth/google", { credential }, { skipAuth: true }),
      );
      useAdminStore.getState().setToken(token.access_token);

      const me = MeOut.parse(await api.get<unknown>("/v1/auth/me"));
      useAdminStore.getState().setAuth({
        adminId: me.id,
        token: token.access_token,
        displayName: me.display_name,
      });
      return me;
    },
    onError: () => {
      useAdminStore.getState().reset();
    },
  });
}
