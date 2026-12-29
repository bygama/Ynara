import { ApiError, parseRetryAfter } from "@ynara/core/api";

/**
 * Descargas de la pestaña Vos (export de memoria y de la cuenta). Vive fuera de
 * `TuView.tsx` para que la vista no pase las 500 líneas y para poder mockear la
 * descarga en los tests (jsdom no implementa `URL.createObjectURL`).
 */

/**
 * Nombre del archivo del export de la cuenta. Es el mismo que propone el
 * `Content-Disposition` del backend (`_ACCOUNT_EXPORT_FILENAME` en
 * `app/api/v1/users.py`). Va fijo porque ese header no es legible desde el
 * browser: el CORS del backend expone el request-id y `Retry-After`, no ese.
 */
export const ACCOUNT_EXPORT_FILENAME = "ynara-account-export.json";

/** Nombre del archivo del export de memoria (sin cambios respecto del anterior). */
export const MEMORY_EXPORT_FILENAME = "ynara-memory-export.json";

/** Baja `data` como un `.json` legible (indentado) con el nombre `filename`. */
export function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revocar en el mismo tick que el click puede cortar la descarga en algún navegador.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Copy cuando el export no coincide con lo que espera esta versión de la app. */
export const CONTRACT_ERROR_MESSAGE =
  "Esta versión de la app no reconoce parte de tus datos, así que no armó la descarga. Recargá la página más tarde.";

/**
 * "un minuto", "15 minutos", "una hora", "2 horas". Redondea siempre para arriba.
 * Lo usa también el borrado de la cuenta (`DeleteAccountDialog`) para su 429.
 */
export function formatWait(seconds: number): string {
  if (seconds <= 60) return "un minuto";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minutos`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "una hora" : `${hours} horas`;
}

/**
 * Copy del toast cuando falla el export de la cuenta. El 429 tiene mensaje propio:
 * la cuota es la misma que la del export de memoria (compartida entre los dos), así
 * que no afirma qué se descargó ni culpa a la persona. El `Retry-After` del backend
 * es la ventana entera del bucket, no lo que falta, por eso el "como mucho".
 */
export function accountExportErrorMessage(error: unknown): string {
  // La respuesta no pasó el mirror Zod: reintentar va a fallar igual y gasta cuota,
  // así que no lo sugiere. Por nombre y no con `instanceof`: el error lo arma el
  // Zod de `@ynara/shared-schemas`, que puede ser otra copia del paquete.
  if (error instanceof Error && error.name === "ZodError") {
    return CONTRACT_ERROR_MESSAGE;
  }
  if (error instanceof ApiError && error.status === 429) {
    const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
    return seconds === null
      ? "Hubo varias descargas hace poco. Probá de nuevo en un rato."
      : `Hubo varias descargas hace poco. Probá de nuevo en ${formatWait(seconds)}, como mucho.`;
  }
  return "No pude descargar tus datos. Fijate si tenés conexión y probá de nuevo.";
}
