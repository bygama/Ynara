import { type ChatRequest, type ChatResponse, ChatResponseSchema } from "@ynara/shared-schemas";
import { ApiError, api } from "./api";

/**
 * Cliente del chat — caso **no-streaming** (`POST /v1/chat`).
 *
 * Usa el fetcher tipado `api.post` (que ya setea `Accept: application/json`).
 * El caso streaming (`POST /v1/chat/stream`) va en `useChatStream` con `fetch`
 * crudo + `ReadableStream` (W3), porque `api.ts` consume el body entero y no
 * sabe de streams — son rutas distintas a propósito (plan §5.2).
 *
 * La respuesta se valida con `ChatResponseSchema` (Pydantic gana, Zod sigue):
 * si el backend devuelve algo que no matchea el contrato, el parse tira y la
 * divergencia se detecta en vez de propagar datos mal formados a la UI.
 */
export async function sendChatMessage(req: ChatRequest): Promise<ChatResponse> {
  const raw = await api.post<unknown>("/v1/chat", req);
  return ChatResponseSchema.parse(raw);
}

/**
 * Extrae el código de error de un cuerpo `{ error: string, ... }` para
 * mapearlo a copy humano vía `chatErrorCopy`; si no hay string ahí, devuelve
 * `undefined` y el copy cae al genérico.
 *
 * Hoy el backend real nunca manda la clave `error` en el chat: los 4xx llegan
 * como `{ detail }` de FastAPI y el 500 es texto plano, así que con una
 * respuesta real esto devuelve `undefined`. Solo el mock de MSW arma ese shape.
 * El contrato completo está en `packages/shared-schemas/src/chat-copy.ts`.
 *
 * Hoy solo lo usa el streaming (`useChatStream`, con el body JSON del response
 * no-ok). Acepta también un `ApiError` para el path no-streaming
 * (`sendChatMessage`), que `ChatScreen` ya no usa.
 */
export function extractErrorCode(source: ApiError | unknown): string | undefined {
  const body = source instanceof ApiError ? source.body : source;
  if (body && typeof body === "object" && "error" in body) {
    const code = (body as { error: unknown }).error;
    if (typeof code === "string") return code;
  }
  return undefined;
}
