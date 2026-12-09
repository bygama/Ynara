import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBackendSessionStore } from "./backendSessions";
import { useChatStore } from "./store";
import { useChatStream } from "./useChatStream";

/**
 * Tests del hook de streaming. No hay `setupServer` de MSW en los unit tests
 * (se mockea en la frontera de fetch, igual que `lib/chat.test.ts` mockea
 * `./api`): acá stubbeamos `global.fetch` con un `Response`-like cuyo `.body`
 * es un `ReadableStream` armado desde un string SSE (encodeado con TextEncoder).
 */

const encoder = new TextEncoder();

/** ReadableStream que emite los chunks dados (ya como strings SSE) en orden. */
function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

/** Stub de un Response ok con un body de stream. */
function okResponse(chunks: string[]): Response {
  return {
    ok: true,
    body: streamFromChunks(chunks),
    headers: new Headers(),
  } as unknown as Response;
}

/** El 404 de una sesión del chat que no existe (o es ajena). */
const SESSION_NOT_FOUND = {
  detail: { code: "session_not_found", message: "sesion no encontrada" },
};

/** Stub de un Response no-ok con un body JSON de error. */
function errorResponse(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    body: null,
    json: async () => body,
  } as unknown as Response;
}

function setupSession(mode: "vida" | "productividad" = "vida") {
  const sessionId = useChatStore.getState().createSession(mode);
  const userMessageId = useChatStore.getState().appendUserMessage(sessionId, "hola");
  return { sessionId, userMessageId };
}

function assistantOf(sessionId: string) {
  return useChatStore.getState().messages[sessionId]?.find((m) => m.role === "assistant");
}

beforeEach(() => {
  useChatStore.getState().reset();
  useBackendSessionStore.getState().reset();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useChatStream", () => {
  it("acumula los deltas en orden y transiciona streaming → done con actions", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Hola"}\n\n',
          'event: token\ndata: {"delta":" mundo"}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[{"id":"a1","name":"calendar.create_event","arguments":{},"result":{}}],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession("productividad");
    const { result } = renderHook(() => useChatStream(sessionId));

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.send(
        { text: "hola", mode: "productividad", session_id: sessionId },
        userMessageId,
      );
    });

    // La voz solo lee con un done real: send devuelve su finish_reason.
    expect(outcome).toEqual({ started: true, finishReason: "stop" });
    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("Hola mundo");
    expect(assistant?.status).toBe("done");
    expect(assistant?.actions).toHaveLength(1);
    expect(useChatStore.getState().streamStatus).toBe("idle");
    expect(result.current.isStreaming).toBe(false);
  });

  it("un step de tool queda en el mensaje mientras corre, sin tocar el texto (#598)", async () => {
    let seen: unknown;
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: step\ndata: {"tool":"calendar.create_event","status":"running"}\n\n',
          'event: step\ndata: {"tool":"calendar.create_event","status":"done"}\n\n',
          'event: token\ndata: {"delta":"Listo"}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession("productividad");
    const { result } = renderHook(() => useChatStream(sessionId));
    // Lo que dice el mensaje justo después del `running` (el primer cambio de
    // `activity` que no es el «pensando» del arranque).
    const unsubscribe = useChatStore.subscribe((state) => {
      const activity = state.messages[sessionId]?.find((m) => m.role === "assistant")?.activity;
      if (seen === undefined && activity?.kind === "step") seen = activity;
    });

    await act(async () => {
      await result.current.send(
        { text: "agendame el dentista", mode: "productividad", session_id: sessionId },
        userMessageId,
      );
    });
    unsubscribe();

    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("Listo");
    expect(assistant?.status).toBe("done");
    expect(seen).toMatchObject({ kind: "step", tool: "calendar.create_event" });
  });

  it("un turno rechazado (content_filter) deja lo que guardó el backend, sin el parcial", async () => {
    // ADR-031 D7: el parcial de la llamada rechazada ya se mostró pero no se
    // guarda; el backend manda después el acuse como un tramo entero.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Dale, lo agendo"}\n\n',
          'event: step\ndata: {"tool":"calendar.create_event","status":"running"}\n\n',
          'event: step\ndata: {"tool":"calendar.create_event","status":"done"}\n\n',
          'event: token\ndata: {"delta":"\\n\\n"}\n\n',
          'event: token\ndata: {"delta":"No puedo"}\n\n',
          'event: token\ndata: {"delta":" seguir"}\n\n',
          'event: token\ndata: {"delta":"\\n\\n"}\n\n',
          'event: token\ndata: {"delta":"Listo, ya quedó hecho."}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"content_filter"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession("productividad");
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "agendame el dentista", mode: "productividad", session_id: sessionId },
        userMessageId,
      );
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("Dale, lo agendo\n\nListo, ya quedó hecho.");
    expect(assistant?.status).toBe("done");
    expect(assistant?.activity).toBeUndefined();
  });

  it("un discard saca el texto previo a la tool y queda solo la respuesta (ADR-040)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Sin hora, va a las 9."}\n\n',
          "event: discard\ndata: {}\n\n",
          'event: step\ndata: {"tool":"task.create_task","status":"running"}\n\n',
          'event: step\ndata: {"tool":"task.create_task","status":"done"}\n\n',
          'event: token\ndata: {"delta":"Listo, te la dejé a las 9."}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession("productividad");
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "anotame entregar el TP el viernes", mode: "productividad", session_id: sessionId },
        userMessageId,
      );
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("Listo, te la dejé a las 9.");
    expect(assistant?.status).toBe("done");
  });

  it("un rechazo después de un discard deja solo lo que guardó el backend", async () => {
    // El texto previo a la tool ya se retiró: lo mostrado al `done` es el
    // parcial rechazado y el acuse, y lo guardado, el acuse.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Dale, lo agendo"}\n\n',
          "event: discard\ndata: {}\n\n",
          'event: step\ndata: {"tool":"calendar.create_event","status":"running"}\n\n',
          'event: step\ndata: {"tool":"calendar.create_event","status":"done"}\n\n',
          'event: token\ndata: {"delta":"No puedo"}\n\n',
          'event: token\ndata: {"delta":"\\n\\n"}\n\n',
          'event: token\ndata: {"delta":"Listo, hecho."}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"content_filter"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession("productividad");
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "agendame el dentista", mode: "productividad", session_id: sessionId },
        userMessageId,
      );
    });

    expect(assistantOf(sessionId)?.text).toBe("Listo, hecho.");
  });

  it("un done con finish_reason='degraded' marca el turno degradado y descarta el texto enlatado", async () => {
    // La IA no disponible (ADR-027): el backend degrada a 200, streamea el texto
    // enlatado por `token` y cierra con finish_reason="degraded". El hook debe
    // reenviar ese finish_reason al store, que marca "degraded" y borra el texto.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Estoy con un problema tecnico"}\n\n',
          'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"degraded"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.status).toBe("degraded");
    // El texto enlatado que llegó por token se descarta (no se muestra la mentira).
    expect(assistant?.text).toBe("");
    expect(useChatStore.getState().streamStatus).toBe("idle");
  });

  it("adopta el session_id real del evento done (mapeo localId→backendId)", async () => {
    // El backend devuelve en `done` el id REAL de la ChatSession que creó (el
    // primer turno mandó session_id:null). El hook debe persistir ese id para que
    // los turnos siguientes lo reusen y encadenen la conversación.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"hola"}\n\n',
          'event: done\ndata: {"session_id":"backend-real-id","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBeNull();

    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      // 1er turno: session_id null (el backend crea la sesión).
      await result.current.send({ text: "hola", mode: "vida", session_id: null }, userMessageId);
    });

    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBe(
      "backend-real-id",
    );
  });

  it("manda los headers de SSE y el Bearer del store", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: done\ndata: {"session_id":"s","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);
    // Token en el store de usuario → debe viajar como Authorization.
    const { useUserStore } = await import("@/stores/user");
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-123" });

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get("Accept")).toBe("text/event-stream");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Authorization")).toBe("Bearer tok-123");
    useUserStore.getState().reset();
  });

  it("reconstruye un token partido entre dos chunks del reader (parser incremental)", async () => {
    // El bloque del token se corta en medio del JSON: el primer chunk deja
    // un bloque incompleto que el parser bufferea hasta el segundo.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"del',
          'ta":"partido"}\n\nevent: done\ndata: {"session_id":"s","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("partido");
    expect(assistant?.status).toBe("done");
  });

  it("un evento error mid-stream llama failAssistantStream", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"empez"}\n\n',
          'event: error\ndata: {"code":"LlmError","message":"reventó"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    // Hubo texto parcial → el assistant queda en error con su parcial, y el
    // user queda error para habilitar el retry.
    const list = useChatStore.getState().messages[sessionId] ?? [];
    const assistant = list.find((m) => m.role === "assistant");
    expect(assistant?.status).toBe("error");
    expect(assistant?.text).toBe("empez");
    expect(assistant?.errorCode).toBe("LlmError");
    expect(list.find((m) => m.role === "user")?.status).toBe("error");
    expect(useChatStore.getState().streamStatus).toBe("error");
  });

  it("un response no-ok falla con el code del body", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(errorResponse(503, { error: "LlmUnavailable", detail: "down" }));
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    // Sin tokens → placeholder descartado, user en error con el code del body.
    const list = useChatStore.getState().messages[sessionId] ?? [];
    expect(list.find((m) => m.role === "assistant")).toBeUndefined();
    const user = list.find((m) => m.role === "user");
    expect(user?.status).toBe("error");
    expect(user?.errorCode).toBe("LlmUnavailable");
  });

  it("un 404 de la sesión del backend la olvida y manda el pedido una vez más, sin sesión ni reemplazo", async () => {
    // La conversación adoptó la sesión de un turno detenido que después se revirtió.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(404, SESSION_NOT_FOUND))
      .mockResolvedValueOnce(
        okResponse([
          'event: token\ndata: {"delta":"Hola"}\n\n',
          'event: done\ndata: {"session_id":"b-nueva","actions":[],"finish_reason":"stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-revertida");
    const { result } = renderHook(() => useChatStream(sessionId));
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.send(
        { text: "hola", mode: "auto", session_id: "b-revertida", replace_stopped: true },
        userMessageId,
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retried = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(retried).toEqual({ text: "hola", mode: "auto", session_id: null });
    expect(outcome).toEqual({ started: true, finishReason: "stop" });
    expect(assistantOf(sessionId)).toMatchObject({ text: "Hola", status: "done" });
    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBe("b-nueva");
  });

  it("un 404 de otra cosa (un proxy en un deploy) no olvida la sesión ni reintenta", async () => {
    const fetchMock = vi.fn().mockResolvedValue(errorResponse(404, { detail: "Not Found" }));
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-1");
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send({ text: "hola", mode: "vida", session_id: "b-1" }, userMessageId);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBe("b-1");
    const user = useChatStore.getState().messages[sessionId]?.find((m) => m.id === userMessageId);
    expect(user?.status).toBe("error");
  });

  it("un 404 sin sesión en el pedido, o el segundo 404, no se reintenta", async () => {
    const fetchMock = vi.fn().mockResolvedValue(errorResponse(404, SESSION_NOT_FOUND));
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send({ text: "hola", mode: "vida", session_id: null }, userMessageId);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = useChatStore.getState().appendUserMessage(sessionId, "otra");
    await act(async () => {
      await result.current.send({ text: "otra", mode: "vida", session_id: "b-x" }, second);
    });
    // Una sola vuelta más: el segundo 404 deja la pregunta en error.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const user = useChatStore.getState().messages[sessionId]?.find((m) => m.id === second);
    expect(user?.status).toBe("error");
  });

  it("un 429 con Retry-After deja la pregunta en error con el plazo del reintento", async () => {
    const response = {
      ok: false,
      status: 429,
      body: null,
      headers: new Headers({ "Retry-After": "12" }),
      json: async () => ({ detail: "Too Many Requests" }),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    const before = Date.now();
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    const user = useChatStore.getState().messages[sessionId]?.find((m) => m.role === "user");
    expect(user?.status).toBe("error");
    expect(user?.errorCode).toBe("rate_limited");
    expect(user?.retryAt).toBeGreaterThanOrEqual(before + 12_000);
  });

  it("detenida antes de que el backend conteste, la pregunta queda detenida sin reemplazar nada", async () => {
    // Un fetch que no contesta hasta el abort: la persona detiene antes de todo.
    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    const { send, cancel } = result.current;

    let sendPromise: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sendPromise = send({ text: "hola", mode: "vida", session_id: sessionId }, userMessageId);
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      cancel();
      await sendPromise;
    });

    const list = useChatStore.getState().messages[sessionId] ?? [];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ text: "hola", status: "error", errorCode: "stopped" });
    expect(list[0]?.replaceOnResend).toBeUndefined();
    expect(result.current.isStreaming).toBe(false);
  });

  it.each([
    ["en un modo fijo", "vida", "b-1", "b-1"],
    ["en «Automático», en un chat nuevo", "auto", "b-nueva", "b-nueva"],
    ["sin la cabecera (un backend anterior), no se marca", "auto", null, undefined],
  ] as const)("detenida con el stream abierto y sin eventos, se marca con la sesión de la cabecera: %s", async (_name, mode, header, replace) => {
    // El backend aceptó (200 con body) pero todavía no mandó nada; el abort
    // corta el body, como en un fetch real.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("Aborted", "AbortError")),
            );
          },
        });
        const headers = new Headers(header === null ? {} : { "X-Chat-Session-Id": header });
        return { ok: true, body, headers } as unknown as Response;
      }),
    );

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    let sendPromise: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sendPromise = result.current.send({ text: "hola", mode, session_id: null }, userMessageId);
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      result.current.cancel();
      await sendPromise;
    });

    const user = useChatStore.getState().messages[sessionId]?.[0];
    expect(user).toMatchObject({ status: "error", errorCode: "stopped" });
    expect(user?.replaceOnResend).toBe(replace);
    // La conversación sigue en la sesión donde quedó el turno, como con el `done`.
    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBe(replace ?? null);
  });

  it("cancel() aborta un stream colgado y marca canceled", async () => {
    // Stream que emite un token y después queda colgado: el siguiente
    // `reader.read()` queda pendiente hasta que el abort del signal lo rechaza
    // con AbortError (modela el comportamiento real de fetch + body stream).
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      const signal = init.signal;
      let emitted = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!emitted) {
            emitted = true;
            controller.enqueue(encoder.encode('event: token\ndata: {"delta":"hola"}\n\n'));
            return;
          }
          // Segundo pull: queda pendiente hasta el abort.
          return new Promise<void>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        },
      });
      return Promise.resolve({ ok: true, body, headers: new Headers() } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    // Capturamos refs estables: tras el primer render el hook no recrea send/cancel.
    const { send, cancel } = result.current;

    let sendPromise: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sendPromise = send({ text: "hola", mode: "vida", session_id: sessionId }, userMessageId);
      // Dejamos que llegue el primer token antes de cancelar.
      await new Promise((r) => setTimeout(r, 0));
    });

    await act(async () => {
      cancel();
      await sendPromise;
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.status).toBe("canceled");
    expect(assistant?.text).toBe("hola");
    expect(useChatStore.getState().streamStatus).toBe("idle");
  });

  it("ignora un segundo send mientras hay uno en vuelo (single in-flight)", async () => {
    // Stream que emite un token y queda colgado: mantiene el primer send en
    // vuelo mientras disparamos el segundo.
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      const signal = init.signal;
      let emitted = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!emitted) {
            emitted = true;
            controller.enqueue(encoder.encode('event: token\ndata: {"delta":"x"}\n\n'));
            return;
          }
          return new Promise<void>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        },
      });
      return Promise.resolve({ ok: true, body, headers: new Headers() } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    const { send, cancel } = result.current;

    let first: Promise<unknown> = Promise.resolve();
    let second: unknown;
    await act(async () => {
      first = send({ text: "uno", mode: "vida", session_id: sessionId }, userMessageId);
      await new Promise((r) => setTimeout(r, 0));
      // Segundo send debe ser no-op (un solo stream en vuelo).
      second = await send({ text: "dos", mode: "vida", session_id: sessionId }, userMessageId);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Avisa que no arrancó, para que quien mandó no deje su mensaje colgado.
    expect(second).toEqual({ started: false, finishReason: null });

    // Limpieza: abortamos el stream colgado para no dejar el test pendiente.
    await act(async () => {
      cancel();
      await first;
    });
  });

  it("un data malformado tira SseParseError y cierra en stream_parse_error", async () => {
    // `data:` no es JSON válido → el parser tira SseParseError dentro de
    // `parser.push`, que el hook mapea a errorCode "stream_parse_error".
    const fetchMock = vi
      .fn()
      .mockResolvedValue(okResponse(["event: token\ndata: {no es json}\n\n"]));
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    // El throw ocurre antes de cualquier token → placeholder vacío descartado,
    // user en error con el code del parser para habilitar el retry.
    const list = useChatStore.getState().messages[sessionId] ?? [];
    expect(list.find((m) => m.role === "assistant")).toBeUndefined();
    const user = list.find((m) => m.role === "user");
    expect(user?.status).toBe("error");
    expect(user?.errorCode).toBe("stream_parse_error");
    expect(useChatStore.getState().streamStatus).toBe("error");
  });

  it("EOF sin evento done cierra el placeholder colgado en done", async () => {
    // El stream emite un token y corta (reader done) sin `done` ni `error`:
    // el hook fuerza el cierre del placeholder que quedó en "streaming".
    const fetchMock = vi
      .fn()
      .mockResolvedValue(okResponse(['event: token\ndata: {"delta":"hola"}\n\n']));
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result } = renderHook(() => useChatStream(sessionId));
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
    });

    const assistant = assistantOf(sessionId);
    expect(assistant?.text).toBe("hola");
    expect(assistant?.status).toBe("done");
    // El store lo cierra en done, pero sin done real no hay finish_reason: la
    // voz no lee un texto que pudo quedar cortado.
    expect(outcome).toEqual({ started: true, finishReason: null });
    expect(useChatStore.getState().streamStatus).toBe("idle");
  });

  it("unmount aborta el stream en vuelo y marca el assistant canceled", async () => {
    // Stream que emite un token y queda colgado hasta el abort. Al desmontar,
    // el cleanup cancela: aborta el signal y marca el assistant "canceled"
    // (status verídico), en vez de dejarlo colgado en "streaming".
    let captured: AbortSignal | undefined;
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      captured = init.signal ?? undefined;
      let emitted = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!emitted) {
            emitted = true;
            controller.enqueue(encoder.encode('event: token\ndata: {"delta":"hola"}\n\n'));
            return;
          }
          return new Promise<void>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        },
      });
      return Promise.resolve({ ok: true, body, headers: new Headers() } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { sessionId, userMessageId } = setupSession();
    const { result, unmount } = renderHook(() => useChatStream(sessionId));

    let sendPromise: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sendPromise = result.current.send(
        { text: "hola", mode: "vida", session_id: sessionId },
        userMessageId,
      );
      await new Promise((r) => setTimeout(r, 0));
    });

    await act(async () => {
      unmount();
      await sendPromise;
    });

    expect(captured?.aborted).toBe(true);
    const assistant = assistantOf(sessionId);
    expect(assistant?.status).toBe("canceled");
    expect(assistant?.text).toBe("hola");
  });
});

describe("useChatStream — modo automático (ADR-035)", () => {
  it("un turno auto que cambia de sesión del backend sigue siendo una conversación local", async () => {
    const sessionId = useChatStore.getState().createSession("vida", { auto: true });
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-vida");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        okResponse([
          'event: token\ndata: {"delta":"Acá estoy."}\n\n',
          'event: done\ndata: {"session_id":"b-bienestar","actions":[],"finish_reason":"stop","mode":"bienestar"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const userMessageId = useChatStore.getState().appendUserMessage(sessionId, "hola");
    const { result } = renderHook(() => useChatStream(sessionId));

    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "auto", session_id: "b-vida" },
        userMessageId,
      );
    });

    expect(useBackendSessionStore.getState().getBackendSessionId(sessionId)).toBe("b-bienestar");
    expect(Object.keys(useChatStore.getState().sessions)).toEqual([sessionId]);
    expect(useChatStore.getState().sessions[sessionId]).toMatchObject({
      mode: "bienestar",
      requestMode: "auto",
    });
    expect(assistantOf(sessionId)).toMatchObject({ mode: "bienestar", auto: true });
  });

  it("sin `mode` en el done (backend anterior) la respuesta guarda el modo pedido", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          okResponse([
            'event: token\ndata: {"delta":"Hola"}\n\n',
            'event: done\ndata: {"session_id":"s1","actions":[],"finish_reason":"stop"}\n\n',
          ]),
        ),
    );
    const { sessionId, userMessageId } = setupSession("vida");
    const { result } = renderHook(() => useChatStream(sessionId));

    await act(async () => {
      await result.current.send({ text: "hola", mode: "vida", session_id: null }, userMessageId);
    });

    expect(assistantOf(sessionId)?.mode).toBe("vida");
    expect(assistantOf(sessionId)?.auto).toBeUndefined();
  });

  it("el 409 session_ended deja la pregunta en error con ese código", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          errorResponse(409, { detail: { code: "session_ended", message: "La sesión terminó." } }),
        ),
    );
    const { sessionId, userMessageId } = setupSession("vida");
    const { result } = renderHook(() => useChatStream(sessionId));

    await act(async () => {
      await result.current.send(
        { text: "hola", mode: "vida", session_id: "b-1", drop_last_turns: 1 },
        userMessageId,
      );
    });

    const question = useChatStore
      .getState()
      .messages[sessionId]?.find((m) => m.id === userMessageId);
    expect(question).toMatchObject({ status: "error", errorCode: "session_ended" });
  });
});
