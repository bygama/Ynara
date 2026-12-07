import type { PasswordResetRequest } from "@ynara/shared-schemas";
import { ApiError, api, parseRetryAfter } from "../../api";

/*
 * Recuperar la contraseña por mail (ADR-034), compartible web + mobile.
 *
 * Dos pasos públicos (`skipAuth`): pedir el código y cambiar la contraseña con él. El backend
 * no dice si hay una cuenta con el mail (D2): la UI muestra siempre el mismo aviso y el mismo
 * error para un código que no sirve, sea por el código o por el mail.
 */

/** `POST /v1/auth/password/forgot` — pide el código. 202 aunque no haya una cuenta. */
export async function requestPasswordReset(email: string): Promise<void> {
  await api.post("/v1/auth/password/forgot", { email }, { skipAuth: true });
}

/**
 * `POST /v1/auth/password/reset` — cambia la contraseña con el código (204). El éxito corta
 * todas las sesiones de la cuenta: después hay que entrar con la contraseña nueva.
 */
export async function resetPassword(input: PasswordResetRequest): Promise<void> {
  await api.post(
    "/v1/auth/password/reset",
    { email: input.email, code: input.code, new_password: input.newPassword },
    { skipAuth: true },
  );
}

/** El aviso después de pedir el código: el mismo haya o no una cuenta (ADR-034 D6). */
export const PASSWORD_RESET_SENT_COPY =
  "Si hay una cuenta con ese mail, te mandamos un código. Puede tardar unos minutos: revisá también el spam.";

/** Después de pedir otro: igual de neutro, haya o no una cuenta. */
export const PASSWORD_RESET_RESENT_COPY =
  "Si hay una cuenta con ese mail, te mandamos otro código. El anterior ya no sirve.";

/** Espera entre pedidos de código: cada uno reemplaza al anterior y hay 3 por hora. */
export const PASSWORD_RESET_RESEND_COOLDOWN_MS = 60_000;

/** Después de cambiarla: las otras sesiones se cerraron y se entra con la nueva. */
export const PASSWORD_RESET_DONE_COPY =
  "Listo, cambiaste tu contraseña y cerramos las sesiones abiertas. Iniciá sesión con la nueva.";

export const PASSWORD_RESET_INVALID_CODE_COPY =
  "El código no sirve o ya venció. Revisalo o pedí uno nuevo.";

export const PASSWORD_RESET_WEAK_PASSWORD_COPY =
  "La contraseña nueva tiene que tener al menos 10 caracteres, con letras y números, y no ser una muy común ni incluir tu mail.";

const PASSWORD_RESET_UNAVAILABLE_COPY =
  "La recuperación por mail no está disponible ahora. Probá de nuevo más tarde.";

/** Un 503 del cambio puede llegar con el código ya gastado (falló el corte de las sesiones). */
const PASSWORD_RESET_CHANGE_UNAVAILABLE_COPY =
  "El cambio de contraseña no está disponible ahora. Probá de nuevo en un rato; si el código ya no anda, pedí otro.";

const PASSWORD_FORGOT_INVALID_EMAIL_COPY = "Revisá el mail: no parece una dirección válida.";

const PASSWORD_RESET_FALLBACK_COPY = "Algo no anduvo. Probá de nuevo en un momento.";

/** Qué campo del form marca un error del cambio de contraseña. */
export type PasswordResetErrorField = "code" | "newPassword" | "form";

/** Error del pedido del código, listo para mostrar. */
export function passwordForgotErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // Un mail que Zod deja pasar y el backend no: reintentar no sirve.
    if (error.status === 422) return PASSWORD_FORGOT_INVALID_EMAIL_COPY;
    if (error.status === 429) return tooManyAttemptsCopy(error);
    if (error.status === 503) return PASSWORD_RESET_UNAVAILABLE_COPY;
  }
  return PASSWORD_RESET_FALLBACK_COPY;
}

/**
 * Cuánto esperar para volver a pedir un código después de un pedido que falló: lo que diga el
 * `Retry-After` de un 429 o, si no, la espera normal entre pedidos.
 */
export function passwordForgotRetryDelayMs(error: unknown): number {
  if (error instanceof ApiError && error.status === 429) {
    const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
    if (seconds !== null) return seconds * 1000;
  }
  return PASSWORD_RESET_RESEND_COOLDOWN_MS;
}

/** Error del cambio de contraseña: el texto y el campo al que va. */
export function passwordResetError(error: unknown): {
  field: PasswordResetErrorField;
  message: string;
} {
  if (error instanceof ApiError) {
    if (error.status === 400) return { field: "code", message: PASSWORD_RESET_INVALID_CODE_COPY };
    if (error.status === 422) return validationError(error.body);
    if (error.status === 429) return { field: "form", message: tooManyAttemptsCopy(error) };
    if (error.status === 503) {
      return { field: "form", message: PASSWORD_RESET_CHANGE_UNAVAILABLE_COPY };
    }
  }
  return { field: "form", message: PASSWORD_RESET_FALLBACK_COPY };
}

/**
 * El 422 de FastAPI trae `detail: [{ loc, ... }]` (sin el valor). Se marca el campo por el
 * `loc`: casi siempre es la contraseña nueva, pero también puede ser el código o el mail.
 */
function validationError(body: unknown): { field: PasswordResetErrorField; message: string } {
  const detail = (body as { detail?: unknown } | null)?.detail;
  const locs = Array.isArray(detail)
    ? detail.flatMap((item) => {
        const loc = (item as { loc?: unknown } | null)?.loc;
        return Array.isArray(loc) ? loc : [];
      })
    : [];
  if (locs.includes("new_password")) {
    return { field: "newPassword", message: PASSWORD_RESET_WEAK_PASSWORD_COPY };
  }
  if (locs.includes("code")) return { field: "code", message: PASSWORD_RESET_INVALID_CODE_COPY };
  return { field: "form", message: "Revisá el mail y el código, y probá de nuevo." };
}

function tooManyAttemptsCopy(error: ApiError): string {
  const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
  if (seconds === null) return "Hubo muchos intentos. Probá de nuevo más tarde.";
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Hubo muchos intentos. Probá de nuevo en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`;
}
