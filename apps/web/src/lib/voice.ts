import {
  applyAuthHeader,
  notifyUnauthorized,
  SessionChangedError,
  tryRefreshSession,
} from "@/lib/api";
import { env } from "@/lib/env";
import { useUserStore } from "@/stores/user";

/**
 * Cliente de la voz (ADR-029): habla SOLO con nuestro backend
 * (`/v1/voice/transcriptions` y `/v1/voice/speech`), nunca con un proveedor
 * (regla 4b). `fetch` crudo como en `useChatStream`: el audio sube como body
 * crudo y el sintetizado vuelve como bytes, y `api.post` solo sabe de JSON.
 *
 * Regla 4a: nada de este módulo loguea el audio, la transcripción ni el texto.
 */

/** Tope del backend para un audio (`VOICE_MAX_AUDIO_BYTES`, 2 MiB). */
export const VOICE_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
/**
 * Tope de un texto a leer. Espejo del default de `VOICE_MAX_SPEECH_CHARS` del
 * backend (`apps/backend/app/core/config.py`, configurable de 1 a 4096): si se
 * baja allá, hay que bajarlo acá, o los textos largos vuelven con 422
 * `speech_too_long` y la respuesta no se lee.
 */
export const VOICE_MAX_SPEECH_CHARS = 2000;
/**
 * Plazo de cada pedido de voz, con el refresco de sesión incluido. Un poco más
 * que `VOICE_REQUEST_DEADLINE_S` del backend (60 s): si la red se cuelga, la voz
 * sale con error y no queda trabada.
 *
 * - `transcribe`: cubre el pedido entero, también la lectura del JSON de la
 *   respuesta. Mientras transcribe no hay nada que tocar para cortarla.
 * - `synthesize`: cubre hasta que llegan los headers. La descarga del audio no
 *   tiene plazo (una lectura larga en una red lenta ya está cobrada); en
 *   "hablando" se corta con un toque, por la `signal` de quien llama.
 */
export const VOICE_REQUEST_TIMEOUT_MS = 70_000;

/**
 * Formatos que se le piden a `MediaRecorder`, en orden de preferencia. Todos
 * entran en la allowlist del backend (`AUDIO_EXTENSIONS`). Chrome y Firefox
 * graban webm/opus; Safari (también el de iOS) graba mp4/AAC.
 */
const RECORDING_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
] as const;

/** Tipos que acepta el backend, sin parámetros (espejo de `AUDIO_EXTENSIONS`). */
const ACCEPTED_AUDIO_TYPES = new Set([
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
]);

/**
 * El primer formato de `RECORDING_TYPES` que el navegador sabe grabar, o
 * `undefined` para dejar que elija él (después se usa `recorder.mimeType`).
 */
export function pickRecordingType(
  isTypeSupported: (type: string) => boolean = (type) =>
    typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type),
): string | undefined {
  return RECORDING_TYPES.find((type) => isTypeSupported(type));
}

/**
 * El `Content-Type` con el que sube el audio: el tipo real del blob, sin
 * parámetros. `null` si el navegador grabó algo que el backend no acepta.
 */
export function uploadContentType(blobType: string): string | null {
  const base = blobType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return ACCEPTED_AUDIO_TYPES.has(base) ? base : null;
}

/**
 * Error de la voz, ya listo para mostrar: `message` es el texto para la
 * persona (el del backend si lo mandó, uno neutro si no).
 */
export class VoiceError extends Error {
  readonly code: string;
  readonly status: number | null;

  constructor(code: string, message: string, status: number | null = null) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
    this.status = status;
  }
}

const GENERIC_MESSAGE = "No pude usar la voz. Probá de nuevo o escribime.";
const TIMEOUT_MESSAGE = "La voz tardó demasiado en responder, probá de nuevo.";

/**
 * Un pedido con plazo: `signal` corta si corta quien llama o si vence el plazo.
 * Se arma con un `AbortController` propio, sin `AbortSignal.any` ni
 * `AbortSignal.timeout` (Safari < 17.4 no tiene el primero), y el timeout se
 * decide por `timedOut()`, no por el nombre del error: cada motor rechaza el
 * fetch abortado a su manera.
 */
type Deadline = {
  signal: AbortSignal;
  /** Venció el plazo (y no fue quien llama el que cortó antes). */
  timedOut: () => boolean;
  /** Llegó la respuesta: el plazo deja de correr; el corte de quien llama sigue. */
  stopTimer: () => void;
  /** Terminó el pedido: suelta el listener sobre la señal de quien llama. */
  dispose: () => void;
};

function deadline(signal: AbortSignal | undefined, ms: number): Deadline {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort(new DOMException("La voz tardó demasiado.", "TimeoutError"));
  }, ms);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => expired,
    stopTimer: () => clearTimeout(timer),
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}
const RATE_LIMIT_MESSAGE = "Fueron muchos pedidos de voz seguidos. Esperá un momento.";

/**
 * Arma un `VoiceError` desde una respuesta no-ok. El backend manda
 * `detail = {code, message}`; el rate-limit genérico de la API manda
 * `detail = "<texto>"` y un 401 o un 500 pueden no traer JSON.
 */
export async function voiceErrorFrom(response: Response): Promise<VoiceError> {
  const body: unknown = await response.json().catch(() => null);
  const detail =
    body && typeof body === "object" && "detail" in body
      ? (body as { detail: unknown }).detail
      : null;
  if (detail && typeof detail === "object") {
    const { code, message } = detail as { code?: unknown; message?: unknown };
    if (typeof code === "string" && typeof message === "string") {
      return new VoiceError(code, message, response.status);
    }
  }
  if (response.status === 429) {
    return new VoiceError("rate_limited", RATE_LIMIT_MESSAGE, 429);
  }
  return new VoiceError("voice_error", GENERIC_MESSAGE, response.status);
}

/**
 * `fetch` autenticado contra nuestra API, con un reintento si el token venció
 * (mismo camino que `useChatStream`). `init.headers` no lleva el Bearer: lo
 * pone `applyAuthHeader`, que solo lo manda a nuestro origen.
 */
async function authedFetch(
  path: string,
  init: RequestInit & { headers: Record<string, string> },
): Promise<Response> {
  const url = `${env.NEXT_PUBLIC_API_URL}${path}`;
  const owner = useUserStore.getState().userId;
  // El audio de una cuenta no se manda con el token de otra, ni le cierra la sesión, ni le
  // llega su respuesta.
  const assertOwner = () => {
    if (useUserStore.getState().userId !== owner) throw new SessionChangedError();
  };
  const headers = new Headers(init.headers);
  applyAuthHeader(headers, url);
  let response = await fetch(url, { ...init, headers });
  assertOwner();
  if (response.status !== 401) return response;

  // Si rechaza (sin red, 429, 5xx), falla la voz y la sesión queda.
  const refreshed = await tryRefreshSession();
  init.signal?.throwIfAborted();
  if (refreshed) {
    const retry = new Headers(init.headers);
    retry.set("Authorization", `Bearer ${refreshed}`);
    response = await fetch(url, { ...init, headers: retry });
    assertOwner();
  }
  if (response.status === 401) {
    const sent = headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
    await notifyUnauthorized(refreshed ?? sent);
  }
  return response;
}

/**
 * Transcribe una toma (`POST /v1/voice/transcriptions`, body crudo). Devuelve
 * el texto sin espacios alrededor; puede ser `""` si la toma fue silencio.
 */
export async function transcribe(audio: Blob, signal?: AbortSignal): Promise<string> {
  const contentType = uploadContentType(audio.type);
  if (!contentType) {
    throw new VoiceError(
      "unsupported_media_type",
      "Este navegador graba en un formato que no uso.",
    );
  }
  if (audio.size === 0) {
    throw new VoiceError("audio_empty", "No llegué a escuchar nada. Probá de nuevo.");
  }
  if (audio.size > VOICE_MAX_AUDIO_BYTES) {
    throw new VoiceError(
      "audio_too_large",
      "El audio es demasiado largo. Probá con algo más corto.",
    );
  }
  let response: Response;
  let body: unknown;
  const limit = deadline(signal, VOICE_REQUEST_TIMEOUT_MS);
  try {
    response = await authedFetch("/v1/voice/transcriptions", {
      method: "POST",
      headers: { "Content-Type": contentType, Accept: "application/json" },
      body: audio,
      signal: limit.signal,
    });
    // Sin `stopTimer`: el plazo cubre también el cuerpo (un JSON chico). Si la
    // red se cuelga después de los headers, la voz no queda en "transcribiendo".
    if (!response.ok) throw await voiceErrorFrom(response);
    // Un JSON roto da `null` (error genérico abajo); un corte (plazo o quien
    // llama) sigue siendo un corte.
    body = await response.json().catch((error: unknown) => {
      if (limit.signal.aborted) throw error;
      return null;
    });
  } catch (error) {
    if (limit.timedOut()) throw new VoiceError("voice_timeout", TIMEOUT_MESSAGE);
    throw error;
  } finally {
    limit.dispose();
  }
  const text = body && typeof body === "object" && "text" in body ? body.text : null;
  if (typeof text !== "string") {
    throw new VoiceError("voice_error", GENERIC_MESSAGE, response.status);
  }
  return text.trim();
}

/**
 * Pide el audio de `text` (`POST /v1/voice/speech`) y lo devuelve entero como
 * Blob `audio/mpeg`. Se junta entero antes de reproducir: es lo único que
 * suena igual en todos los navegadores, Safari de iOS incluido.
 */
export async function synthesize(text: string, signal?: AbortSignal): Promise<Blob> {
  let response: Response;
  let audio: Blob;
  const limit = deadline(signal, VOICE_REQUEST_TIMEOUT_MS);
  try {
    response = await authedFetch("/v1/voice/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text }),
      signal: limit.signal,
    });
    // El plazo es hasta la respuesta: la descarga del audio no se corta por tiempo.
    limit.stopTimer();
    if (!response.ok) throw await voiceErrorFrom(response);
    audio = await response.blob();
  } catch (error) {
    if (limit.timedOut()) throw new VoiceError("voice_timeout", TIMEOUT_MESSAGE);
    throw error;
  } finally {
    limit.dispose();
  }
  if (audio.size === 0) {
    throw new VoiceError("voice_error", GENERIC_MESSAGE, response.status);
  }
  return audio;
}

/**
 * Lo que Ynara dice en voz alta de una respuesta escrita en markdown: sin
 * bloques de código, sin la sintaxis (enlaces, énfasis, títulos, viñetas) y
 * recortado al tope del backend en el último fin de oración que entre.
 */
export function speakableText(markdown: string, max = VOICE_MAX_SPEECH_CHARS): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, " ")
    // Solo `*` y `~~`: el `_` aparece dentro de palabras (snake_case) y se rompería.
    .replace(/(\*\*|\*|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return (end > max / 2 ? cut.slice(0, end + 1) : cut).trim();
}
