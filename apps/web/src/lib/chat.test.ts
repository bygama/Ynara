import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { extractErrorCode, sendChatMessage } from "./chat";

vi.mock("./api", async () => ({
  api: { post: vi.fn() },
  ApiError: (await import("@ynara/core/api")).ApiError,
}));

const mockedPost = vi.mocked(api.post);

afterEach(() => {
  vi.clearAllMocks();
});

describe("sendChatMessage", () => {
  it("postea a /v1/chat y devuelve el ChatResponse validado", async () => {
    mockedPost.mockResolvedValueOnce({
      text: "hola",
      actions: [],
      session_id: "sess-1",
      finish_reason: "stop",
    });

    const res = await sendChatMessage({ text: "hola", mode: "vida" });

    expect(mockedPost).toHaveBeenCalledWith("/v1/chat", { text: "hola", mode: "vida" });
    expect(res.text).toBe("hola");
    expect(res.actions).toEqual([]);
  });

  it("aplica el default actions:[] cuando el backend lo omite", async () => {
    mockedPost.mockResolvedValueOnce({ text: "ok", session_id: "s", finish_reason: "stop" });
    const res = await sendChatMessage({ text: "x", mode: "estudio" });
    expect(res.actions).toEqual([]);
  });

  it("tira si la respuesta no matchea el contrato (Zod)", async () => {
    mockedPost.mockResolvedValueOnce({ text: 123, session_id: "s" });
    await expect(sendChatMessage({ text: "x", mode: "vida" })).rejects.toThrow();
  });
});

// Contrato real de errores del chat (ver packages/shared-schemas/src/chat-copy.ts): el
// backend no manda la clave `error`, así que con respuestas reales no hay código.
describe("extractErrorCode", () => {
  it("devuelve undefined con los cuerpos que manda el backend real", () => {
    expect(extractErrorCode({ detail: "demasiados intentos, intente mas tarde" })).toBeUndefined();
    expect(extractErrorCode({ detail: [{ loc: ["body", "text"], msg: "x" }] })).toBeUndefined();
    // 500 de texto plano cuando el cuerpo llega (mobile, o web same-origin): `response.json()`
    // falla y el hook pasa null. En web cross-origin ese 500 no trae CORS y cae al catch.
    expect(extractErrorCode(null)).toBeUndefined();
  });

  it("lee `error` cuando viene, como en el mock de MSW", () => {
    expect(extractErrorCode({ error: "validation", detail: "texto requerido" })).toBe("validation");
  });
});
