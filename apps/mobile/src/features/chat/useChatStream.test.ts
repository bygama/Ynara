import { createBackendSessionStore, createChatStore } from "@ynara/core/features/chat";
import type { ChatRequest } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El turno contra el backend, con los stores de verdad. El hook no se monta (acá no hay RN):
 * se llama con los hooks de React reducidos a lo que hacen en el primer render.
 */
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, () => {}],
}));
vi.mock("expo/fetch", () => ({ fetch: fetchMock }));
vi.mock("@ynara/core/api", async (original) => ({
  ...(await original<typeof import("@ynara/core/api")>()),
  applyAuthHeader: () => {},
  getBaseUrl: () => "http://api.test",
  notifyUnauthorized: () => {},
  tryRefreshSession: async () => null,
}));
vi.mock("@/lib/env", () => ({ shouldEnableMocks: false }));
vi.stubGlobal("__DEV__", false);

const memory = () => {
  const saved = new Map<string, string>();
  return {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => void saved.set(name, value),
    removeItem: (name: string) => void saved.delete(name),
  };
};
const chats = createChatStore(memory());
const backend = createBackendSessionStore(memory());
vi.mock("@/stores/chat", () => ({
  useChatStore: Object.assign(
    (pick: (s: ReturnType<typeof chats.getState>) => unknown) => pick(chats.getState()),
    { getState: () => chats.getState() },
  ),
}));
vi.mock("@/stores/backendSessions", () => ({
  useBackendSessionStore: (pick: (s: ReturnType<typeof backend.getState>) => unknown) =>
    pick(backend.getState()),
}));

const { useChatStream: turnsOf } = await import("./useChatStream");

const token = (delta: string) => `event: token\ndata: ${JSON.stringify({ delta })}\n\n`;
const done = (sessionId: string) =>
  `event: done\ndata: ${JSON.stringify({ session_id: sessionId, actions: [], finish_reason: "stop" })}\n\n`;
const stream = (savedIn: string, ...events: string[]) =>
  new Response(events.join(""), { headers: { "X-Chat-Session-Id": savedIn } });
const rejected = (status: number, code: string) =>
  Response.json({ detail: { code, message: "" } }, { status });

const sentBodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as ChatRequest);
const list = (id: string) => chats.getState().messages[id] ?? [];

function newChat() {
  const id = chats.getState().createSession("vida");
  const { send, cancel } = turnsOf(id);
  /** Lo que hace la pantalla con «Mandar» y con «Reintentar». */
  const post = (text: string, messageId: string) =>
    send({ text, mode: "vida", session_id: backend.getState().getBackendSessionId(id) }, messageId);
  const ask = async (text: string) => {
    const question = chats.getState().appendUserMessage(id, text);
    await post(text, question);
    return question;
  };
  return { id, ask, retry: post, cancel };
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe("una respuesta que se corta y se manda de nuevo", () => {
  it("la que cerró sin terminar reemplaza el turno que guardó el backend", async () => {
    fetchMock
      .mockResolvedValueOnce(stream("b-1", token("a medi")))
      .mockResolvedValueOnce(stream("b-1", token("entera"), done("b-1")));
    const { id, ask, retry } = newChat();
    const question = await ask("hola");
    expect(list(id)[0]).toMatchObject({ status: "error", replaceOnResend: "b-1" });
    await retry("hola", question);
    expect(sentBodies()).toEqual([
      { text: "hola", mode: "vida", session_id: null },
      { text: "hola", mode: "vida", session_id: "b-1", replace_stopped: true },
    ]);
    expect(list(id).map((m) => m.text)).toEqual(["hola", "entera"]);
    expect(list(id)[0]).not.toHaveProperty("replaceOnResend");
  });

  it("la que se detuvo sin texto, y la que se cortó antes de saber si llegó, también", async () => {
    const { id, ask, retry, cancel } = newChat();
    fetchMock.mockResolvedValueOnce(stream("b-1", token("buenas"), done("b-1")));
    await ask("hola");
    fetchMock.mockImplementationOnce(async () => {
      cancel();
      throw new DOMException("Aborted", "AbortError");
    });
    const stopped = await ask("detenida");
    expect(list(id).at(-1)).toMatchObject({ replaceOnResend: "b-1", resendUnsure: true });
    fetchMock.mockResolvedValueOnce(stream("b-1", token("dale"), done("b-1")));
    await retry("detenida", stopped);
    expect(sentBodies().at(-1)).toMatchObject({ session_id: "b-1", replace_stopped: true });

    fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
    await ask("sin red");
    expect(list(id).at(-1)).toMatchObject({ replaceOnResend: "b-1", resendUnsure: true });
  });

  it.each([
    ["ya no se puede reemplazar", rejected(409, "session_ended"), "b-1"],
    ["esa sesión se revirtió", rejected(404, "session_not_found"), null],
  ])("si %s, sale una vez más como un mensaje cualquiera", async (_, response, next) => {
    fetchMock
      .mockResolvedValueOnce(stream("b-1"))
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(stream("b-2", token("dale"), done("b-2")));
    const { id, ask, retry } = newChat();
    await retry("hola", await ask("hola"));
    expect(sentBodies().at(-1)).toEqual({ text: "hola", mode: "vida", session_id: next });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(list(id).map((m) => `${m.text} [${m.status}]`)).toEqual(["hola [done]", "dale [done]"]);
    expect(backend.getState().getBackendSessionId(id)).toBe("b-2");
  });

  it("un error del backend no guardó nada: no hay qué reemplazar", async () => {
    const failed = 'event: error\ndata: {"code":"LlmError","message":""}\n\n';
    fetchMock
      .mockResolvedValueOnce(stream("b-1", failed))
      .mockResolvedValueOnce(rejected(503, "LlmUnavailable"));
    const { id, ask, retry } = newChat();
    const question = await ask("hola");
    expect(list(id)[0]).not.toHaveProperty("replaceOnResend");
    await retry("hola", question);
    expect(sentBodies().at(-1)).toEqual({ text: "hola", mode: "vida", session_id: null });
    expect(list(id)[0]).toMatchObject({ status: "error", errorCode: "LlmUnavailable" });
  });
});
