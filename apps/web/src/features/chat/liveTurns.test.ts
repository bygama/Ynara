import { act, renderHook, waitFor } from "@testing-library/react";
import {
  CHAT_SESSION_HEADER,
  CHAT_SESSION_NOT_FOUND_CODE,
  CHAT_STOPPED_CODE,
} from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearWebSession } from "@/lib/session";
import { useUserStore } from "@/stores/user";
import { useBackendSessionStore } from "./backendSessions";
import { syncHistory } from "./historySync";
import { hasLiveTurn, startTurn, stopTurn } from "./liveTurns";
import { useChatStore } from "./store";
import { useChatStream } from "./useChatStream";
import { deleteWithUndo } from "./v2/deleteWithUndo";

/**
 * Los turnos viven aparte de la pantalla: qué pasa con uno en curso cuando la
 * persona se va, vuelve, lo detiene, borra la charla, cierra la sesión o cambia
 * de cuenta. El `fetch` se maneja a mano: cada turno emite cuando el test quiere.
 */

const encoder = new TextEncoder();

type Wire = {
  request: RequestInit;
  token: (delta: string) => void;
  done: (sessionId: string) => void;
  fail: (error: Error) => void;
};
let wires: Wire[] = [];

function wire(index: number): Wire {
  const found = wires[index];
  if (!found) throw new Error(`no salió el pedido ${index}`);
  return found;
}

function openWire(init: RequestInit): Response {
  let sink: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller;
    },
  });
  const emit = (chunk: string) => {
    if (!init.signal?.aborted) sink?.enqueue(encoder.encode(chunk));
  };
  init.signal?.addEventListener("abort", () => {
    try {
      sink?.error(new DOMException("Aborted", "AbortError"));
    } catch {
      // ya cerrado
    }
  });
  wires.push({
    request: init,
    token: (delta) => emit(`event: token\ndata: ${JSON.stringify({ delta })}\n\n`),
    done: (sessionId) =>
      emit(
        `event: done\ndata: ${JSON.stringify({ session_id: sessionId, actions: [], finish_reason: "stop" })}\n\n`,
      ),
    fail: (error) => sink?.error(error),
  });
  return {
    ok: true,
    status: 200,
    body,
    headers: new Headers({ [CHAT_SESSION_HEADER]: "b-1" }),
  } as unknown as Response;
}

/** Una charla con una pregunta en camino. */
function ask(text = "hola") {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  const question = chat.appendUserMessage(id, text);
  const turn = startTurn(id, { text, mode: "vida", session_id: null }, question);
  return { id, question, turn };
}

const messagesOf = (id: string) => useChatStore.getState().messages[id] ?? [];
const answerOf = (id: string) => messagesOf(id).find((m) => m.role === "assistant");
const savedChats = () => localStorage.getItem("ynara.chat") ?? "";
/** Deja correr lo que esté pendiente del stream. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let stopSync = () => {};
beforeEach(() => {
  localStorage.clear();
  useUserStore.getState().reset();
  useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana" });
  useChatStore.getState().reset();
  useBackendSessionStore.getState().reset();
  wires = [];
  stopSync = syncHistory();
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => Promise.resolve(openWire(init))),
  );
});

afterEach(async () => {
  stopSync();
  // Las charlas se van y con ellas cualquier turno que haya quedado abierto.
  useChatStore.getState().reset();
  await settle();
  useUserStore.getState().reset();
  vi.unstubAllGlobals();
});

describe("salir del chat con la respuesta en camino", () => {
  it("la respuesta sigue llegando sin pantalla y al volver está entera", async () => {
    const { id, turn } = ask();
    const first = renderHook(() => useChatStream(id));
    await waitFor(() => expect(wires).toHaveLength(1));
    await act(async () => {
      wire(0).token("Había ");
      await settle();
    });
    first.unmount();

    wire(0).token("una vez.");
    wire(0).done("b-1");
    await expect(turn).resolves.toEqual({ started: true, finishReason: "stop" });

    const back = renderHook(() => useChatStream(id));
    expect(back.result.current.isStreaming).toBe(false);
    expect(answerOf(id)).toMatchObject({ status: "done", text: "Había una vez." });
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");
  });

  it("al volver a mitad, la pantalla la sigue en vivo y la puede detener", async () => {
    const { id, turn } = ask();
    renderHook(() => useChatStream(id)).unmount();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("Había ");
    await waitFor(() => expect(answerOf(id)?.text).toBe("Había "));

    const back = renderHook(() => useChatStream(id));
    expect(back.result.current.isStreaming).toBe(true);
    await act(async () => {
      wire(0).token("una vez");
      await settle();
    });
    expect(answerOf(id)?.text).toBe("Había una vez");

    await act(async () => {
      back.result.current.cancel();
      await turn;
    });
    expect(wire(0).request.signal?.aborted).toBe(true);
    expect(back.result.current.isStreaming).toBe(false);
    expect(answerOf(id)).toMatchObject({ status: "canceled", text: "Había una vez" });
    expect(answerOf(id)?.leftScreen).toBeUndefined();
  });

  it("si se corta la red afuera de la pantalla, la pregunta queda para reintentar", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).fail(new TypeError("network"));
    await expect(turn).resolves.toEqual({ started: true, finishReason: null });

    expect(messagesOf(id)).toEqual([expect.objectContaining({ id: question, status: "error" })]);
    // Nada queda trabado: se puede mandar de nuevo.
    const back = renderHook(() => useChatStream(id));
    expect(back.result.current.isStreaming).toBe(false);
    await act(async () => {
      void back.result.current.send({ text: "hola", mode: "vida", session_id: null }, question);
      await settle();
    });
    expect(back.result.current.isStreaming).toBe(true);
  });
});

describe("dos charlas a la vez", () => {
  it("cada una sigue su turno: detener una no toca la otra", async () => {
    const a = ask("a");
    const b = ask("b");
    await waitFor(() => expect(wires).toHaveLength(2));
    wire(0).token("de a");
    wire(1).token("de b");
    await waitFor(() => expect(answerOf(b.id)?.text).toBe("de b"));

    stopTurn(b.id);
    await b.turn;
    expect(hasLiveTurn(a.id)).toBe(true);
    wire(0).token(" entera");
    wire(0).done("b-a");
    await a.turn;
    expect(answerOf(a.id)).toMatchObject({ status: "done", text: "de a entera" });
    expect(answerOf(b.id)).toMatchObject({ status: "canceled", text: "de b" });
  });

  it("un segundo envío en la misma charla no arranca", async () => {
    const { id } = ask();
    const again = useChatStore.getState().appendUserMessage(id, "otra");
    await expect(
      startTurn(id, { text: "otra", mode: "vida", session_id: null }, again),
    ).resolves.toEqual({ started: false, finishReason: null });
    expect(wires).toHaveLength(1);
  });
});

describe("borrar la charla a mitad", () => {
  it("corta el turno y lo que faltaba no la trae de vuelta", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    useChatStore.getState().deleteSession(id);
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    expect(useChatStore.getState().messages[id]).toBeUndefined();
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBeNull();
    // El borrado se guardó aunque hubiera un turno abierto.
    expect(savedChats()).not.toContain(id);
  });

  it("al deshacer vuelve como una pregunta detenida, para reemplazar la que guardó el backend", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    const { undo } = deleteWithUndo(id);
    await turn;
    undo();
    expect(messagesOf(id)).toEqual([
      expect.objectContaining({
        id: question,
        status: "error",
        errorCode: CHAT_STOPPED_CODE,
        replaceOnResend: "b-1",
      }),
    ]);
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");
  });
});

describe("cerrar la sesión o cambiar de cuenta a mitad", () => {
  it("al cerrar la sesión se corta y no queda nada guardado", async () => {
    const { id, turn } = ask("lo de ana");
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("para ana");
    await waitFor(() => expect(answerOf(id)?.text).toBe("para ana"));

    clearWebSession(undefined, { revokeRemote: false });
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(useChatStore.getState().sessions).toEqual({});
    expect(savedChats()).not.toContain("ana");
    expect(useBackendSessionStore.getState().byLocalId).toEqual({});
  });

  it("lo que el navegador entrega después de cerrar la sesión no se guarda", async () => {
    // Un body que no se entera del corte: el `done` llega igual.
    let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal("fetch", () =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            sink = controller;
          },
        }),
      } as unknown as Response),
    );
    const { turn } = ask("lo de ana");
    await settle();
    clearWebSession(undefined, { revokeRemote: false });
    sink?.enqueue(
      encoder.encode(
        'event: done\ndata: {"session_id":"b-ana","actions":[],"finish_reason":"stop"}\n\n',
      ),
    );
    await turn;
    expect(useBackendSessionStore.getState().byLocalId).toEqual({});
  });

  it("si otra pestaña entró con otra cuenta, no manda ni guarda lo de la anterior", async () => {
    // El turno espera el refresh del token cuando la otra pestaña cambia la cuenta.
    let answer: (response: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { id, turn } = ask("lo de ana");

    const saved = JSON.stringify({ state: { sessions: {}, messages: {} }, version: 0 });
    localStorage.setItem("ynara.chat", saved);
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({ state: { userId: "beto", token: "tok-beto" }, version: 0 }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: "ynara.user" }));
    expect(useUserStore.getState().userId).toBe("beto");
    expect(useChatStore.getState().sessions[id]).toBeUndefined();

    answer({ ok: false, status: 401, json: async () => null } as unknown as Response);
    await turn;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(useUserStore.getState().token).toBe("tok-beto");
    expect(localStorage.getItem("ynara.chat")).toBe(saved);
  });

  it("si la cuenta cambia mientras se renueva el token, el pedido no sale de nuevo", async () => {
    useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana", refreshToken: "ref-ana" });
    let renew: (response: Response) => void = () => {};
    const streamed = vi.fn();
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/v1/chat/stream")) {
        streamed();
        return Promise.resolve(Response.json(null, { status: 401 }));
      }
      return new Promise<Response>((resolve) => {
        renew = resolve;
      });
    });
    const { turn } = ask("lo de ana");
    await waitFor(() => expect(streamed).toHaveBeenCalledOnce());
    await settle();
    clearWebSession(undefined, { revokeRemote: false });
    useUserStore.getState().setAuth({ userId: "beto", token: "tok-beto" });
    renew(
      Response.json({
        access_token: "tok-ana-2",
        refresh_token: "ref-ana-2",
        token_type: "bearer",
        expires_in: 900,
      }),
    );
    await turn;
    expect(streamed).toHaveBeenCalledOnce();
    expect(savedChats()).not.toContain("ana");
  });

  it("si la cuenta cambia mientras se lee un 404, no se reintenta ni se olvida nada", async () => {
    let body: (value: unknown) => void = () => {};
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 404,
        json: () =>
          new Promise((resolve) => {
            body = resolve;
          }),
      } as unknown as Response),
    );
    vi.stubGlobal("fetch", fetchMock);
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const turn = startTurn(
      id,
      { text: "lo de ana", mode: "vida", session_id: "b-1" },
      chat.appendUserMessage(id, "lo de ana"),
    );
    await settle();
    clearWebSession(undefined, { revokeRemote: false });
    body({ detail: { code: CHAT_SESSION_NOT_FOUND_CODE } });
    await turn;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(savedChats()).not.toContain("ana");
  });

  it("si la cuenta cambia sin vaciar las charlas, el turno se corta igual", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("para ana");
    await waitFor(() => expect(answerOf(id)?.text).toBe("para ana"));
    useUserStore.getState().setAuth({ userId: "beto", token: "tok-beto" });
    expect(wire(0).request.signal?.aborted).toBe(true);
    await expect(turn).resolves.toEqual({ started: true, finishReason: null });
    // No queda en curso para siempre, ni se guarda lo que había llegado.
    expect(messagesOf(id)).toEqual([expect.objectContaining({ role: "user", status: "error" })]);
    expect(savedChats()).not.toContain("para ana");
  });

  it("renovar el token de la misma cuenta no lo corta", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    useUserStore.getState().setTokens({ token: "tok-ana-2", refreshToken: "r2" });
    wire(0).token("sigue");
    wire(0).done("b-1");
    await turn;
    expect(answerOf(id)).toMatchObject({ status: "done", text: "sigue" });
  });
});

describe("lo que se guarda con un turno abierto", () => {
  it("abrir otra charla se guarda ya, y los tokens no se escriben de a uno", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    const other = useChatStore.getState().createSession("estudio");
    expect(savedChats()).toContain(other);

    const setItem = vi.spyOn(Storage.prototype, "setItem");
    for (let i = 0; i < 20; i += 1) wire(0).token(`t${i} `);
    await waitFor(() => expect(answerOf(id)?.text).toContain("t19"));
    expect(setItem.mock.calls.filter(([key]) => key === "ynara.chat")).toHaveLength(0);
    setItem.mockRestore();

    wire(0).done("b-1");
    await turn;
    expect(savedChats()).toContain("t19");
  });
});

describe("los topes de lo que se guarda", () => {
  it("la respuesta que termina en una charla con más de 100 mensajes se guarda", async () => {
    const chat = useChatStore.getState();
    const { id, turn } = ask("la primera");
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("ok");
    wire(0).done("b-1");
    await turn;
    for (let i = 0; i < 110; i += 1) chat.appendUserMessage(id, `n${i}`);
    const question = chat.appendUserMessage(id, "la última");
    const last = startTurn(id, { text: "la última", mode: "vida", session_id: "b-1" }, question);
    await waitFor(() => expect(wires).toHaveLength(2));
    wire(1).token("respuesta final");
    // Otra pestaña escribe con el turno abierto: no recorta lo que hay acá.
    window.dispatchEvent(new StorageEvent("storage", { key: "ynara.chat" }));
    wire(1).done("b-1");
    await last;
    expect(messagesOf(id)).toHaveLength(114);
    const saved = JSON.parse(savedChats()).state.messages[id];
    expect(saved).toHaveLength(100);
    expect(saved.at(-1)).toMatchObject({ status: "done", text: "respuesta final" });
  });
});

describe("dos pestañas", () => {
  const fromOtherTab = (change: (saved: { state: Record<string, unknown> }) => void) => {
    const saved = JSON.parse(savedChats()) as { state: Record<string, unknown> };
    change(saved);
    localStorage.setItem("ynara.chat", JSON.stringify(saved));
    window.dispatchEvent(new StorageEvent("storage", { key: "ynara.chat" }));
  };

  it("una charla nueva de la otra aparece acá y la próxima escritura no la pisa", () => {
    const mine = useChatStore.getState().createSession("vida");
    fromOtherTab(({ state }) => {
      const sessions = state.sessions as Record<string, unknown>;
      const messages = state.messages as Record<string, unknown>;
      sessions.otra = { id: "otra", mode: "vida", createdAt: 1, updatedAt: 1 };
      messages.otra = [{ id: "q", role: "user", text: "desde la otra", status: "done" }];
    });
    expect(messagesOf("otra")).toHaveLength(1);
    useChatStore.getState().appendUserMessage(mine, "hola");
    expect(savedChats()).toContain("desde la otra");
  });

  it("no toca la respuesta que está llegando acá", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("en ");
    await waitFor(() => expect(answerOf(id)?.text).toBe("en "));
    fromOtherTab(() => {});
    wire(0).token("vivo");
    wire(0).done("b-1");
    await turn;
    expect(answerOf(id)).toMatchObject({ status: "done", text: "en vivo" });
  });

  it("una charla borrada en la otra se va de acá y corta su turno", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    fromOtherTab(({ state }) => {
      state.sessions = {};
      state.messages = {};
    });
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
  });
});
