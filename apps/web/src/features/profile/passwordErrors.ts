import { ApiError, parseRetryAfter } from "@ynara/core/api";
import { PASSWORD_RESET_WEAK_PASSWORD_COPY } from "@ynara/core/features/auth";
import { formatWait } from "./download";

/*
 * Lo que dice Vos cuando falla algo de la contraseña o de las sesiones. Todas las respuestas
 * de error del backend dejan la cuenta como estaba; sin respuesta no se sabe, y no se afirma.
 */

/** Qué campo marca el error; `form`, el pie del formulario. */
export type PasswordErrorField = "current" | "next" | "form";
export type PasswordError = { field: PasswordErrorField; message: string };

const OFFLINE = "No pude conectarme. Fijate si tenés internet y probá de nuevo.";
const UNAVAILABLE = "No pude hacerlo ahora y no cambió nada. Probá de nuevo en un rato.";
const UNKNOWN = "Algo no anduvo. Probá de nuevo en un momento.";

/** El `Retry-After` del backend es la ventana entera, no lo que falta: de ahí el «como mucho». */
function tooMany(error: ApiError): string {
  const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
  return seconds === null
    ? "Hubo varios intentos hace poco. Probá de nuevo en un rato."
    : `Hubo varios intentos hace poco. Probá de nuevo en ${formatWait(seconds)}, como mucho.`;
}

/** Lo que da igual en los tres pedidos: sin conexión, muchos intentos, no disponible. */
function common(error: unknown): string {
  // `fetch` tira `TypeError` cuando no hubo respuesta.
  if (error instanceof TypeError) return OFFLINE;
  if (error instanceof ApiError && error.status === 429) return tooMany(error);
  if (error instanceof ApiError && error.status === 503) return UNAVAILABLE;
  return UNKNOWN;
}

export function changePasswordError(error: unknown): PasswordError {
  if (error instanceof ApiError && error.status === 403) {
    return { field: "current", message: "Esa no es tu contraseña actual." };
  }
  if (error instanceof ApiError && error.status === 422) {
    return { field: "next", message: PASSWORD_RESET_WEAK_PASSWORD_COPY };
  }
  return { field: "form", message: common(error) };
}

export function setPasswordError(error: unknown): PasswordError {
  if (error instanceof ApiError && error.status === 403) {
    return {
      field: "form",
      message:
        "No pude confirmar con Google. Probá de nuevo con la cuenta de Google con la que entrás.",
    };
  }
  if (error instanceof ApiError && error.status === 422) {
    return { field: "next", message: PASSWORD_RESET_WEAK_PASSWORD_COPY };
  }
  return { field: "form", message: common(error) };
}

export function revokeOthersErrorMessage(error: unknown): string {
  // El backend no reconoció la sesión de acá: reintentar no alcanza.
  if (error instanceof ApiError && error.status === 403) {
    return "No pude confirmar tu sesión y no cerré las otras. Cerrá sesión, volvé a entrar y probá de nuevo.";
  }
  return common(error);
}
