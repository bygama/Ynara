import { ApiError, parseRetryAfter } from "@ynara/core/api";
import type { AccountDeleteRequest } from "@ynara/shared-schemas";

/**
 * "un minuto", "15 minutos", "una hora", "2 horas". Redondea siempre para arriba.
 * Mismo criterio que el `formatWait` de la web (`features/profile/download.ts`).
 */
function formatWait(seconds: number): string {
  if (seconds <= 60) return "un minuto";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minutos`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "una hora" : `${hours} horas`;
}

/**
 * Copy del error del borrado de la cuenta, el mismo que muestra la web. 403: la
 * contraseña no coincide. 429: pasó el techo de intentos; el `Retry-After` del backend
 * es la ventana entera del bucket, no lo que falta, por eso el «como mucho».
 */
export function deleteAccountErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) {
    return "La contraseña no es correcta.";
  }
  if (error instanceof ApiError && error.status === 429) {
    const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
    return seconds === null
      ? "Hubo varios intentos hace poco. Probá de nuevo en un rato."
      : `Hubo varios intentos hace poco. Probá de nuevo en ${formatWait(seconds)}, como mucho.`;
  }
  return "No se pudo borrar tu cuenta. Intentá de nuevo.";
}

type DeletionDeps = {
  /** `DELETE /v1/users/me`: la mutation de `useDeleteAccount`. */
  deleteAccount: (input: AccountDeleteRequest) => Promise<void>;
  /** Lo que sigue al 204: limpiar la sesión local y salir a la bienvenida. */
  onDeleted: () => void;
};

/**
 * Pide el borrado y da la cuenta por borrada recién cuando el backend lo confirmó.
 * Devuelve `null` si se borró, o el mensaje para mostrar si falló: ahí `onDeleted` no
 * corre, así la sesión solo se cierra cuando la cuenta de verdad dejó de existir.
 */
export async function confirmAccountDeletion(
  password: string,
  { deleteAccount, onDeleted }: DeletionDeps,
): Promise<string | null> {
  try {
    await deleteAccount({ password });
  } catch (error) {
    return deleteAccountErrorMessage(error);
  }
  onDeleted();
  return null;
}
