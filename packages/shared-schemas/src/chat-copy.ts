import { CHAT_SESSION_ENDED_CODE, CHAT_TURN_NOT_REPLACEABLE_CODE } from "./chat";

/**
 * Copy de usuario del chat: compartido web + mobile para no divergir.
 *
 * Contrato real de errores de /v1/chat y /v1/chat/stream (ver el plan,
 * seccion 2.5). El backend NO manda el nombre de una clase LlmError al
 * cliente:
 *
 * - Un LlmError del modelo o de los embeddings de la memoria se absorbe en
 *   route() como turno degradado: 200 (o evento `done`) con
 *   finish_reason="degraded". La UI muestra CHAT_PAUSED_COPY; no pasa por
 *   chatErrorCopy.
 * - 401/404/409/429 llegan como `{"detail": "<texto>"}` y el 422 como
 *   `{"detail": [...]}`, el shape de FastAPI, sin clave `error`.
 * - ModelNotServedError (deploy roto) y cualquier bug no anticipado dan un
 *   500 de texto plano, sin JSON. Ese 500 sale sin headers de CORS, asi que
 *   en web el fetch probablemente rechaza como error de red; en mobile llega
 *   y el json() falla.
 * - El evento SSE `error` siempre trae code "stream_error". El cliente suma
 *   "stream_parse_error" cuando el stream no parsea.
 *
 * Asi, hoy todo error real del chat cae a CHAT_ERROR_FALLBACK. Todo el texto
 * de usuario vive aca para facilitar i18n futuro.
 */

/**
 * Codigo que pone el cliente a un 429 del chat sin codigo propio en el cuerpo:
 * el rate-limit de la ventana o el turno anterior que todavia no termino. No lo
 * manda el backend.
 */
export const CHAT_RATE_LIMITED_CODE = "rate_limited";

/**
 * `error` del 429 del tope diario de uso del chat (`{ error, detail }`, con
 * `Retry-After` hasta la medianoche de Argentina). Mismo valor que
 * `DAILY_LIMIT_CODE` de `apps/backend/app/api/v1/_http.py`. Su copy dice a qué
 * hora se puede seguir: `chatDailyLimitCopy`.
 */
export const CHAT_DAILY_LIMIT_CODE = "daily_limit_reached";

/**
 * Codigo que pone el cliente a una pregunta que la persona detuvo antes de que
 * llegara la respuesta. No lo manda el backend: el turno igual sigue y se
 * guarda allá (`_chat_stream.py`, decisión 3), así que mandarla de nuevo lo
 * reemplaza. No es un fallo: no se anuncia.
 */
export const CHAT_STOPPED_CODE = "stopped";

/** Copy generico cuando el codigo de error es interno o desconocido. */
export const CHAT_ERROR_FALLBACK = "Algo falló de mi lado. Probá de nuevo.";

/**
 * Copy por codigo de error, con claves que llevan el nombre de una clase
 * LlmError del backend.
 *
 * Ninguna de estas claves llega hoy (ver el contrato arriba), ni desde el
 * backend real ni desde el mock de MSW: solo las usan los tests. Quedan para
 * cuando el backend mande un codigo propio en el cuerpo de error o en el
 * evento SSE. Las claves que falten caen al fallback.
 */
export const CHAT_ERROR_COPY: Record<string, string> = {
  LlmTimeoutError: "Me colgué un segundo, ¿lo reintentás?",
  LlmUnavailableError: "No te puedo responder ahora mismo. Probá en un rato.",
  LlmOverloadedError: "Estoy saturado, dame un momento y reintentá.",
  LlmBadRequestError: "No pude procesar eso. ¿Lo reformulás?",
  LlmContextOverflowError: "Esta charla se hizo muy larga. Arrancá una nueva.",
  // 409 de repetir o editar en una sesión que ya cerró (`{ detail: { code } }`,
  // este sí llega del backend real): la pregunta queda para mandarla de nuevo.
  [CHAT_SESSION_ENDED_CODE]: "Esta conversación ya cerró. Mandalo como mensaje nuevo.",
  [CHAT_RATE_LIMITED_CODE]: "Necesito un momento antes de seguir.",
  [CHAT_DAILY_LIMIT_CODE]: "Llegaste al límite de hoy. Podés seguir mañana.",
  [CHAT_STOPPED_CODE]: "Detenida",
  // 409 de repetir o editar un intercambio que no se puede reemplazar: igual
  // que `session_ended`, la pregunta queda para mandarla como mensaje nuevo.
  [CHAT_TURN_NOT_REPLACEABLE_CODE]: "Ese mensaje no se puede cambiar. Mandalo como mensaje nuevo.",
};

/**
 * Si el backend rechazó repetir o editar (409 con `session_ended` o
 * `turn_not_replaceable`): el hilo vuelve como estaba y la pregunta queda al
 * final para mandarla como mensaje nuevo. No es un fallo del turno.
 */
export function chatResendRejected(code: string | null | undefined): boolean {
  return code === CHAT_SESSION_ENDED_CODE || code === CHAT_TURN_NOT_REPLACEABLE_CODE;
}

/**
 * El copy del tope diario con la hora en que se puede seguir («00:00», en la
 * zona del dispositivo); sin hora, «mañana».
 */
export function chatDailyLimitCopy(reopensAt: string | null): string {
  return reopensAt === null
    ? (CHAT_ERROR_COPY[CHAT_DAILY_LIMIT_CODE] ?? CHAT_ERROR_FALLBACK)
    : `Llegaste al límite de hoy. Podés seguir desde las ${reopensAt}.`;
}

/**
 * Devuelve el copy humano para un codigo de error del chat.
 * Cae al generico si no hay codigo o si no esta en CHAT_ERROR_COPY, que es
 * lo que pasa con todo error real del chat hoy.
 */
export function chatErrorCopy(code: string | null | undefined): string {
  if (!code) {
    return CHAT_ERROR_FALLBACK;
  }
  return CHAT_ERROR_COPY[code] ?? CHAT_ERROR_FALLBACK;
}

/**
 * Copy honesto para un turno DEGRADADO (`finish_reason === "degraded"`): la IA
 * no esta disponible ahora mismo (apagada a proposito o caida). A diferencia de
 * un error, no es un fallo del turno del usuario: el resto de Ynara sigue
 * andando. Generico-honesto a proposito: es verdad tanto si el LLM esta pausado
 * como en el caso raro de contexto excedido, asi que NO menciona una causa
 * concreta. El front descarta el texto enlatado del backend y muestra ESTE copy.
 */
export const CHAT_PAUSED_COPY =
  "La IA no está disponible ahora mismo. El resto de Ynara sigue andando; probá de nuevo en un rato.";

/** Devuelve el copy honesto para un turno degradado ("IA no disponible"). */
export function chatPausedCopy(): string {
  return CHAT_PAUSED_COPY;
}
