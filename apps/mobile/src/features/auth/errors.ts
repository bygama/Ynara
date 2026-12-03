import { ApiError } from "@ynara/core/api";
import {
  inviteErrorMessage,
  SIGNUP_LOGIN_FAILED_COPY,
  SignupLoginError,
} from "@ynara/core/features/auth";

export type AuthMode = "signup" | "login";

/**
 * Mapea un error de auth a un mensaje accionable en español. Compartido por el
 * login de la bienvenida y el signup del onboarding. Puro (importa `ApiError` de
 * `@ynara/core/api`, no de `@/lib/api`) para no arrastrar side-effects al test.
 */
export function authErrorMessage(error: unknown, mode: AuthMode): string {
  // El alta salió bien y el login no: la cuenta ya existe, hay que iniciar sesión.
  if (error instanceof SignupLoginError) return SIGNUP_LOGIN_FAILED_COPY;
  // Si el backend exige invitación (apagado por default), su 403 trae el motivo en
  // `detail.code`. El alta no tiene campo para el código: se muestra como error del form.
  const inviteMessage = inviteErrorMessage(error);
  if (inviteMessage) return inviteMessage;
  if (error instanceof ApiError) {
    if (error.status === 401) return "Email o contraseña incorrectos.";
    if (error.status === 409 || error.status === 400) {
      return mode === "signup"
        ? "Ese email ya tiene una cuenta. Iniciá sesión."
        : "No pudimos validar tus datos.";
    }
    if (error.status === 422) return "Revisá el email y la contraseña.";
  }
  return "Algo no anduvo. Probá de nuevo en un momento.";
}
