import { type ChatRequest, type ChatResponse, ChatResponseSchema } from "@ynara/shared-schemas";
import { ApiError, api } from "../../api";

/*
 * Cliente del chat — caso no-streaming (`POST /v1/chat`), compartido web +
 * mobile (ADR-012). El streaming (`POST /v1/chat/stream`) va aparte con
 * `expo/fetch`/`fetch` + ReadableStream (M2), porque el cliente HTTP consume el
 * body entero y no sabe de streams.
 *
 * La respuesta se valida con `ChatResponseSchema` (Pydantic gana, Zod sigue):
 * si el backend devuelve algo fuera de contrato, el parse tira y la divergencia
 * se detecta en vez de propagarse a la UI.
 */
export async function sendChatMessage(req: ChatRequest): Promise<ChatResponse> {
  const raw = await api.post<unknown>("/v1/chat", req);
  return ChatResponseSchema.parse(raw);
}

/**
 * Extrae el código de error de un cuerpo `{ error: string, ... }` o
 * `{ detail: { code: string } }` para mapearlo a copy humano con
 * `chatErrorCopy`; sin string ahí devuelve `undefined` (cae al genérico).
 *
 * Hoy el backend real nunca manda la clave `error` en el chat: los 4xx llegan
 * como `{ detail }` de FastAPI y el 500 es texto plano, así que con una
 * respuesta real esto devuelve `undefined`. Solo el mock de MSW arma ese shape.
 * El contrato completo está en `packages/shared-schemas/src/chat-copy.ts`.
 */
export function extractErrorCode(source: ApiError | unknown): string | undefined {
  const body = source instanceof ApiError ? source.body : source;
  if (body && typeof body === "object" && "error" in body) {
    const code = (body as { error: unknown }).error;
    if (typeof code === "string") return code;
  }
  // `{ detail: { code } }`: el 409 `session_ended` de repetir o editar en una
  // sesión que ya cerró (`CHAT_SESSION_ENDED_CODE`).
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (detail && typeof detail === "object" && "code" in detail) {
      const code = (detail as { code: unknown }).code;
      if (typeof code === "string") return code;
    }
  }
  return undefined;
}
