import { act, renderHook, waitFor } from "@testing-library/react";
import {
  chatTurnTarget,
  createChatStore,
  TURN_BEAT_MS,
  TURN_GRACE_MS,
} from "@ynara/core/features/chat";
import {
  CHAT_SESSION_ENDED_CODE,
  CHAT_SESSION_HEADER,
  CHAT_SESSION_NOT_FOUND_CODE,
  CHAT_STOPPED_CODE,
  type ChatRequest,
  type Mode,
} from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientStorage } from "@/lib/clientStorage";
import { clearWebSession } from "@/lib/session";
import { useUserStore } from "@/stores/user";
import { useBackendSessionStore } from "./backendSessions";
import { OTHER_TAB_CODE, OTHER_TURN_CODE } from "./constants";
import { deleteConversation } from "./conversations";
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
  /** El backend avisa que el turno falló (y lo revierte). */
  error: (code: string) => void;
  /** Se corta la red. */
  fail: (error: Error) => void;
  /** La conexión se cierra sin `done` ni `error`. */
  close: () => void;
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
    error: (code) =>
      emit(`event: error\ndata: ${JSON.stringify({ code, message: "No se pudo" })}\n\n`),
    fail: (error) => sink?.error(error),
    close: () => sink?.close(),
  });
  return {
    ok: true,
    status: 200,
    body,
    headers: new Headers({ [CHAT_SESSION_HEADER]: "b-1" }),
  } as unknown as Response;
}

/** Una charla con una pregunta en camino. */
function ask(text = "hola", backendId: string | null = null) {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  const question = chat.appendUserMessage(id, text);
  const turn = startTurn(id, { text, mode: "vida", session_id: backendId }, question);
  return { id, question, turn };
}

function chatOf(id: string) {
  const found = useChatStore.getState().sessions[id];
  if (!found) throw new Error("no está la charla");
  return found;
}
const messagesOf = (id: string) => useChatStore.getState().messages[id] ?? [];
const answerOf = (id: string) => messagesOf(id).find((m) => m.role === "assistant");
const savedChats = () => localStorage.getItem("ynara.chats") ?? "";
/** Deja correr lo que esté pendiente del stream. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let stopSync = () => {};
beforeEach(() => {
  localStorage.clear();
  // Primero, como en la app: monta con `Providers` y sigue todo cambio de cuenta.
  stopSync = syncHistory();
  useUserStore.getState().reset();
  useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana" });
  useChatStore.getState().reset();
  useBackendSessionStore.getState().reset();
  wires = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => Promise.resolve(openWire(init))),
  );
});

afterEach(async () => {
  // Las charlas se van y con ellas cualquier turno que haya quedado abierto.
  useChatStore.getState().reset();
  await settle();
  useUserStore.getState().reset();
  stopSync();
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

    // El backend sigue y guarda el turno: reintentar tiene que reemplazarlo, ahí.
    expect(messagesOf(id)).toEqual([
      expect.objectContaining({ id: question, status: "error", replaceOnResend: "b-1" }),
    ]);
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");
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

describe("la conexión se corta con el pedido aceptado", () => {
  it("a mitad del texto: queda lo leído, y reintentar reemplaza el turno guardado", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("a medi");
    await waitFor(() => expect(answerOf(id)?.text).toBe("a medi"));
    wire(0).fail(new TypeError("network"));
    await turn;
    expect(messagesOf(id)).toEqual([
      expect.objectContaining({ id: question, status: "error", replaceOnResend: "b-1" }),
      expect.objectContaining({ status: "error", text: "a medi" }),
    ]);

    // El reintento sale y se acepta: su respuesta ocupa el lugar de la cortada.
    const again = startTurn(
      id,
      { text: "hola", mode: "vida", session_id: "b-1", replace_stopped: true },
      question,
    );
    await waitFor(() => expect(wires).toHaveLength(2));
    wire(1).token("entera");
    wire(1).done("b-1");
    await again;
    expect(messagesOf(id).map((m) => m.text)).toEqual(["hola", "entera"]);
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
  });

  it("se cierra sin `done` con texto: la respuesta queda incompleta, para seguirla", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("a medi");
    await waitFor(() => expect(answerOf(id)?.text).toBe("a medi"));
    wire(0).close();
    await expect(turn).resolves.toEqual({ started: true, finishReason: null });
    expect(answerOf(id)).toMatchObject({ status: "canceled", leftScreen: true, text: "a medi" });
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");
  });

  it("se cierra sin `done` ni texto: la pregunta queda para reintentar, no detenida", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    wire(0).close();
    await turn;
    expect(messagesOf(id)).toEqual([
      expect.objectContaining({ id: question, status: "error", replaceOnResend: "b-1" }),
    ]);
    expect(messagesOf(id)[0]?.errorCode).toBeUndefined();
  });

  it("si el backend avisa que falló, revirtió: no hay turno que reemplazar ni sesión", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    wire(0).error("stream_error");
    await turn;
    expect(messagesOf(id)).toEqual([expect.objectContaining({ status: "error" })]);
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBeNull();
  });

  it("al recargar la página, el turno queda asentado en lo guardado", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    // La que el navegador guarda para volver no se va: sigue en curso.
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    expect(hasLiveTurn(id)).toBe(true);
    expect(JSON.parse(savedChats()).state.messages[id].at(-1).status).toBe("streaming");

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(JSON.parse(savedChats()).state.messages[id]).toEqual([
      expect.objectContaining({ id: question, status: "error", replaceOnResend: "b-1" }),
    ]);
    await turn;
  });
});

describe("se corta antes de que el backend conteste", () => {
  /** El pedido sale y nadie contesta hasta que el test corta la red. */
  let cut: (error: Error) => void = () => {};
  const silent = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      cut = reject;
      init.signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      );
    });
  /** Cada pedido, con la respuesta que diga el test. */
  function answerWith(...responses: Response[]) {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve(responses.shift() ?? openWire(init));
    });
    return bodies;
  }
  const ended = () =>
    Response.json({ detail: { code: CHAT_SESSION_ENDED_CODE, message: "" } }, { status: 409 });
  const resend = { text: "hola", mode: "vida", session_id: "b-7", replace_stopped: true } as const;

  it.each([
    ["se cae la red", () => cut(new TypeError("Failed to fetch"))],
    ["la detiene la persona", (id: string) => stopTurn(id)],
    [
      "se recarga la página",
      () => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })),
    ],
  ])("%s: el turno pudo guardarse, y mandarla de nuevo lo reemplaza", async (_, interrupt) => {
    vi.stubGlobal("fetch", silent);
    const { id, question, turn } = ask("hola", "b-7");
    await settle();
    interrupt(id);
    await turn;
    const marked = { id: question, status: "error", replaceOnResend: "b-7", resendUnsure: true };
    expect(messagesOf(id)).toEqual([expect.objectContaining(marked)]);
    // También para la pestaña que se abra después.
    expect(JSON.parse(savedChats()).state.messages[id]).toEqual([expect.objectContaining(marked)]);

    const bodies = answerWith();
    const again = startTurn(id, resend, question);
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("dale");
    wire(0).done("b-7");
    await again;
    expect(bodies).toEqual([resend]);
    expect(messagesOf(id).map((m) => m.text)).toEqual(["hola", "dale"]);
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
    expect(messagesOf(id)[0]).not.toHaveProperty("resendUnsure");
  });

  it("si contesta el proxy por el backend, tampoco se sabe", async () => {
    answerWith(new Response("", { status: 504 }));
    const { id, turn } = ask("hola", "b-7");
    await turn;
    expect(messagesOf(id)[0]).toMatchObject({ replaceOnResend: "b-7", resendUnsure: true });
  });

  it.each([
    429, 500, 503,
  ])("un %i del backend no guardó nada: no hay qué reemplazar", async (status) => {
    answerWith(Response.json(null, { status }));
    const { id, turn } = ask("hola", "b-7");
    await turn;
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
  });

  it("en una charla nueva guardada sin id, no hay sesión que marcar", async () => {
    vi.stubGlobal("fetch", silent);
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const { firstBackendId: _none, ...old } = chatOf(id);
    useChatStore.setState((s) => ({ sessions: { ...s.sessions, [id]: old } }));
    const question = chat.appendUserMessage(id, "hola");
    const turn = startTurn(id, { text: "hola", mode: "vida", session_id: null }, question);
    cut(new TypeError("Failed to fetch"));
    await turn;
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
    const bodies = answerWith();
    void startTurn(id, { text: "hola", mode: "vida", session_id: null }, question);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty("new_session_id");
  });

  describe("en una charla nueva", () => {
    const fresh = { text: "hola", mode: "vida", session_id: null } as const;
    const chosen = (id: string) => chatOf(id).firstBackendId;
    async function cutFirst() {
      vi.stubGlobal("fetch", silent);
      const first = ask();
      const firstId = chosen(first.id);
      cut(new TypeError("Failed to fetch"));
      await first.turn;
      return { ...first, firstId };
    }

    it("el reintento sale con el mismo id de sesión y reemplaza; con la respuesta, ya no va", async () => {
      const { id, question, firstId } = await cutFirst();
      expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
      expect(messagesOf(id)[0]).toMatchObject({ replaceOnResend: firstId, resendUnsure: true });

      const bodies = answerWith();
      const again = startTurn(id, { ...fresh, replace_stopped: true }, question);
      await waitFor(() => expect(wires).toHaveLength(1));
      wire(0).token("dale");
      wire(0).done("b-1");
      await again;
      expect(bodies).toEqual([{ ...fresh, replace_stopped: true, new_session_id: firstId }]);
      expect(answerOf(id)).toMatchObject({ status: "done", text: "dale" });
      expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");
      expect(chosen(id)).toBeUndefined();
    });

    it("al elegir otro modo a mano, la sesión que se abre también lleva su id, y vuelve a ella", async () => {
      const { id, turn } = ask();
      await waitFor(() => expect(wires).toHaveLength(1));
      wire(0).done("b-1");
      await turn;
      const other = { text: "otra", mode: "estudio", session_id: null } as const;
      const question = useChatStore.getState().appendUserMessage(id, "otra");
      vi.stubGlobal("fetch", silent);
      const cutTurn = startTurn(id, other, question);
      cut(new TypeError("Failed to fetch"));
      await cutTurn;
      const newId = chosen(id);
      expect(newId).toMatch(/^[0-9a-f-]{36}$/);
      expect(messagesOf(id).at(-1)).toMatchObject({ replaceOnResend: newId, resendUnsure: true });
      expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-1");

      const bodies = answerWith();
      const again = startTurn(id, { ...other, replace_stopped: true }, question);
      await waitFor(() => expect(wires).toHaveLength(2));
      wire(1).done("b-2");
      await again;
      expect(bodies).toEqual([{ ...other, replace_stopped: true, new_session_id: newId }]);
      expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("b-2");
      expect(chosen(id)).toBeUndefined();
    });

    it("en «Automático», el id es solo de la primera sesión: la que abre otro modo es la que vale", async () => {
      const chat = useChatStore.getState();
      const id = chat.createSession("vida", { auto: true });
      const firstId = chosen(id);
      const auto = { text: "hola", mode: "auto", session_id: null } as const;
      const question = chat.appendUserMessage(id, "hola");
      vi.stubGlobal("fetch", silent);
      const first = startTurn(id, auto, question);
      cut(new TypeError("Failed to fetch"));
      await first;

      const bodies = answerWith();
      const again = startTurn(id, { ...auto, replace_stopped: true }, question);
      await waitFor(() => expect(wires).toHaveLength(1));
      wire(0).done("b-estudio");
      await again;
      expect(bodies).toEqual([{ ...auto, replace_stopped: true, new_session_id: firstId }]);
      // Lo que se corte después vuelve a esa, no a la primera.
      vi.stubGlobal("fetch", silent);
      const next = chat.appendUserMessage(id, "otra");
      const second = startTurn(id, { ...auto, text: "otra", session_id: "b-estudio" }, next);
      cut(new TypeError("Failed to fetch"));
      await second;
      expect(messagesOf(id).at(-1)).toMatchObject({ replaceOnResend: "b-estudio" });
    });

    it("con la sesión confirmada, aunque no haya respuesta, sigue por esa", async () => {
      const { id, turn } = ask();
      await waitFor(() => expect(wires).toHaveLength(1));
      await settle();
      wire(0).close();
      await turn;
      const next = useChatStore.getState().appendUserMessage(id, "otra");
      const bodies = answerWith();
      void startTurn(id, { text: "otra", mode: "vida", session_id: "b-1" }, next);
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ text: "otra", mode: "vida", session_id: "b-1" });
    });

    it.each([
      [
        "el id es de otra persona",
        () =>
          Response.json(
            { detail: { code: CHAT_SESSION_NOT_FOUND_CODE, message: "" } },
            { status: 404 },
          ),
      ],
      ["esa sesión ya cerró", ended],
      [
        "esa sesión está en otro modo",
        () => Response.json({ detail: "no se puede cambiar de modo" }, { status: 409 }),
      ],
    ])("si %s, sale una sola vez más, con otro id y sin reemplazar", async (_, refusal) => {
      const { id, question, firstId } = await cutFirst();
      const bodies = answerWith(refusal(), refusal());
      await startTurn(id, { ...fresh, replace_stopped: true }, question);
      expect(bodies).toEqual([
        { ...fresh, replace_stopped: true, new_session_id: firstId },
        { ...fresh, new_session_id: chosen(id) },
      ]);
      expect(chosen(id)).not.toBe(firstId);
      expect(messagesOf(id)[0]).toMatchObject({ status: "error" });
    });

    it("un 404 que no habla de la sesión no cambia el id", async () => {
      const bodies = answerWith(Response.json(null, { status: 404 }));
      const { id, turn } = ask();
      const firstId = chosen(id);
      await turn;
      expect(bodies).toHaveLength(1);
      expect(chosen(id)).toBe(firstId);
    });
  });

  it("si esa sesión ya cerró, el reintento sale como un mensaje cualquiera", async () => {
    vi.stubGlobal("fetch", silent);
    const { id, question, turn } = ask("hola", "b-7");
    cut(new TypeError("Failed to fetch"));
    await turn;
    const bodies = answerWith(ended());
    const again = startTurn(id, resend, question);
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("dale");
    wire(0).done("b-8");
    await again;
    expect(bodies).toEqual([resend, { text: "hola", mode: "vida", session_id: "b-7" }]);
    expect(answerOf(id)).toMatchObject({ status: "done", text: "dale" });
  });

  it("uno que el backend sí aceptó, con la sesión cerrada, lo avisa y no abre otra", async () => {
    const { id, question, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    wire(0).close();
    await turn;
    // Un segundo corte antes del 200 no vuelve dudoso lo que ya se sabía.
    vi.stubGlobal("fetch", silent);
    const second = startTurn(id, { ...resend, session_id: "b-1" }, question);
    cut(new TypeError("Failed to fetch"));
    await second;
    expect(messagesOf(id)[0]).toMatchObject({ replaceOnResend: "b-1" });
    expect(messagesOf(id)[0]).not.toHaveProperty("resendUnsure");

    const bodies = answerWith(ended());
    await startTurn(id, { ...resend, session_id: "b-1" }, question);
    expect(bodies).toHaveLength(1);
    expect(messagesOf(id)[0]?.errorCode).toBe(CHAT_SESSION_ENDED_CODE);
  });
});

describe("la sesión del backend y el modo", () => {
  /**
   * El backend: cada sesión abierta tiene un modo. Un modo explícito que no es el suyo da 409
   * sin código; en «Automático» abre otra en el modo que elija (`picks`).
   */
  function backend() {
    const open = new Map<string, Mode>();
    const sent: ChatRequest[] = [];
    const state = { picks: "vida" as Mode };
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as ChatRequest;
      sent.push(body);
      const current = body.session_id ?? body.new_session_id ?? null;
      const its = current === null ? undefined : open.get(current);
      const mode = body.mode === "auto" ? state.picks : body.mode;
      if (its !== undefined && its !== mode && body.mode !== "auto") {
        const detail = "no se puede cambiar de modo en una sesion abierta";
        return Promise.resolve(Response.json({ detail }, { status: 409 }));
      }
      const id = its === undefined || its === mode ? (current ?? "b-nueva") : `b-${mode}`;
      open.set(id, mode);
      return Promise.resolve(
        new Response(openWire(init).body, { headers: { [CHAT_SESSION_HEADER]: id } }),
      );
    });
    return { sent, state };
  }
  /** Manda como la pantalla: el modo y la sesión salen de la charla. */
  function send(id: string, text: string) {
    const question = useChatStore.getState().appendUserMessage(id, text);
    const mapped = useBackendSessionStore.getState().getBackendSessionId(id);
    const target = chatTurnTarget(chatOf(id), mapped, { autoEnabled: true });
    return { question, turn: startTurn(id, { text, ...target }, question) };
  }
  const mapped = (id: string) => useBackendSessionStore.getState().getBackendSessionId(id);
  async function answered(id: string, text: string) {
    const n = wires.length;
    const { turn } = send(id, text);
    await waitFor(() => expect(wires).toHaveLength(n + 1));
    await settle();
    wire(n).done(mapped(id) ?? "");
    await turn;
    expect(messagesOf(id).at(-1)).toMatchObject({ role: "assistant", status: "done" });
  }
  async function cutAfterAccepted(id: string, text: string) {
    const n = wires.length;
    const { question, turn } = send(id, text);
    await waitFor(() => expect(wires).toHaveLength(n + 1));
    await settle();
    wire(n).fail(new TypeError("network error"));
    await turn;
    expect(messagesOf(id).at(-1)).toMatchObject({ id: question, status: "error" });
  }

  it("cortada después de elegir otro modo, volver al anterior no traba la charla", async () => {
    const { sent } = backend();
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    await answered(id, "hola");
    const first = mapped(id);
    chat.setSessionMode(id, "estudio");
    await cutAfterAccepted(id, "explicame derivadas");
    const second = mapped(id);
    expect(second).not.toBe(first);
    chat.setSessionMode(id, "vida");
    await answered(id, "otra cosa");
    // De una: sin un 409 en el medio.
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ mode: "vida", session_id: null });
    expect([first, second]).not.toContain(sent[2]?.new_session_id);
    await answered(id, "y otra");
    expect(sent[3]).toEqual({ text: "y otra", mode: "vida", session_id: mapped(id) });
  });

  it("si se queda en el modo que eligió, sigue en la sesión que se abrió", async () => {
    const { sent } = backend();
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    await answered(id, "hola");
    chat.setSessionMode(id, "estudio");
    await cutAfterAccepted(id, "explicame derivadas");
    const second = mapped(id);
    await answered(id, "seguí con integrales");
    expect(sent.at(-1)).toEqual({
      text: "seguí con integrales",
      mode: "estudio",
      session_id: second,
    });
  });

  it("si el backend revierte ese turno, vuelve a la sesión de antes con su modo", async () => {
    const { sent } = backend();
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    await answered(id, "hola");
    const first = mapped(id);
    chat.setSessionMode(id, "estudio");
    const { turn } = send(id, "explicame derivadas");
    await waitFor(() => expect(wires).toHaveLength(2));
    await settle();
    expect(chatOf(id).mode).toBe("estudio");
    wire(1).error("LlmError");
    await turn;
    expect(chatOf(id)).toMatchObject({ mode: "vida", requestMode: "estudio" });
    chat.setSessionMode(id, "vida");
    await answered(id, "otra cosa");
    expect(sent.at(-1)).toEqual({ text: "otra cosa", mode: "vida", session_id: first });
  });

  it("en «Automático» no se sabe qué modo eligió: si no es el que se fija después, abre otra", async () => {
    const { sent, state } = backend();
    const chat = useChatStore.getState();
    const id = chat.createSession("vida", { auto: true });
    await answered(id, "hola");
    state.picks = "estudio";
    await cutAfterAccepted(id, "explicame derivadas");
    expect(mapped(id)).toBe("b-estudio");
    // Y si sigue en «Automático», va a esa.
    await cutAfterAccepted(id, "y las integrales");
    expect(sent.at(-1)).toMatchObject({ mode: "auto", session_id: "b-estudio" });

    chat.setSessionMode(id, "vida");
    await answered(id, "otra cosa");
    expect(sent.slice(3)).toEqual([
      { text: "otra cosa", mode: "vida", session_id: "b-estudio" },
      { text: "otra cosa", mode: "vida", session_id: null, new_session_id: mapped(id) },
    ]);
    await answered(id, "y otra");
    expect(sent.at(-1)).toMatchObject({ mode: "vida", session_id: mapped(id) });
    expect(sent).toHaveLength(6);
  });

  it("en «Automático» el modo de la charla no cambia hasta que la respuesta lo dice", async () => {
    backend();
    const id = useChatStore.getState().createSession("estudio", { auto: true });
    await cutAfterAccepted(id, "hola");
    expect(chatOf(id)).toMatchObject({ mode: "estudio", requestMode: "auto" });
  });

  it("si el que abre otra se corta sin respuesta, el reintento vuelve a esa misma", async () => {
    const chat = useChatStore.getState();
    const bodies: ChatRequest[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      if (bodies.length > 1) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(Response.json({ detail: "otro modo" }, { status: 409 }));
    });
    const id = chat.createSession("vida");
    useBackendSessionStore.getState().setBackendSessionId(id, "b-estudio");
    // Quedó de un intento anterior, en otro modo.
    const stale = chat.renewFirstBackendId(id);
    const { turn } = send(id, "hola");
    await turn;
    const next = bodies[1]?.new_session_id;
    expect(next).toMatch(/^[0-9a-f-]{36}$/);
    expect(next).not.toBe(stale);
    expect(messagesOf(id)[0]).toMatchObject({ replaceOnResend: next, resendUnsure: true });
    await send(id, "otra").turn;
    expect(bodies[2]).toMatchObject({ session_id: null, new_session_id: next });
  });

  it("si el segundo pedido también se rechaza, no insiste", async () => {
    const refuse = vi.fn(() => Promise.resolve(Response.json({ detail: "otra" }, { status: 409 })));
    vi.stubGlobal("fetch", refuse);
    const { id, turn } = ask("hola", "b-7");
    await turn;
    expect(refuse).toHaveBeenCalledTimes(2);
    expect(messagesOf(id)[0]).toMatchObject({ status: "error" });
  });
});

describe("detener mientras se renueva el token", () => {
  it("libera la charla, y el turno viejo no se lleva al nuevo cuando termina", async () => {
    useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana", refreshToken: "ref-ana" });
    let renew: (response: Response) => void = () => {};
    let expired = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (!url.endsWith("/v1/chat/stream")) {
        return new Promise<Response>((resolve) => {
          renew = resolve;
        });
      }
      if (!expired) return Promise.resolve(openWire(init));
      expired = false;
      return Promise.resolve(Response.json(null, { status: 401 }));
    });
    const { id, question, turn } = ask();
    await settle();
    stopTurn(id);
    expect(hasLiveTurn(id)).toBe(false);

    const again = startTurn(id, { text: "hola", mode: "vida", session_id: null }, question);
    await waitFor(() => expect(wires).toHaveLength(1));
    renew(Response.json(null, { status: 401 }));
    await turn;
    expect(hasLiveTurn(id)).toBe(true);
    wire(0).token("dale");
    wire(0).done("b-1");
    await expect(again).resolves.toEqual({ started: true, finishReason: "stop" });
    expect(answerOf(id)).toMatchObject({ status: "done", text: "dale" });
  });
});

describe("no se puede renovar el token", () => {
  it.each([
    ["sin red", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["con el límite de pedidos", () => Promise.resolve(Response.json(null, { status: 429 }))],
    ["con el servidor caído", () => Promise.resolve(Response.json(null, { status: 503 }))],
  ])("%s, la pregunta queda para reintentar y la sesión sigue", async (_, renewal) => {
    useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana", refreshToken: "ref-ana" });
    let down = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (!url.endsWith("/v1/chat/stream")) return renewal();
      return Promise.resolve(down ? Response.json(null, { status: 401 }) : openWire(init));
    });
    const { id, question, turn } = ask("hola", "b-7");
    await turn;
    expect(messagesOf(id)).toEqual([
      expect.objectContaining({ id: question, status: "error", errorCode: undefined }),
    ]);
    // El 401 no llegó a correr el turno.
    expect(messagesOf(id)[0]).not.toHaveProperty("replaceOnResend");
    expect(useUserStore.getState()).toMatchObject({ userId: "ana", token: "tok-ana" });

    down = false;
    const again = startTurn(id, { text: "hola", mode: "vida", session_id: "b-7" }, question);
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("dale");
    wire(0).done("b-7");
    await again;
    expect(answerOf(id)).toMatchObject({ status: "done", text: "dale" });
  });
});

describe("el token se rechaza dos veces", () => {
  const authOf = (init: RequestInit) => new Headers(init.headers).get("Authorization");
  /** El backend solo acepta `valid`; renovar da `tok-ana-2`, que también rechaza. */
  function accepts(valid: string, onRejected: () => void) {
    const sent: (string | null)[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (!url.endsWith("/v1/chat/stream")) {
        return Promise.resolve(
          Response.json({
            access_token: "tok-ana-2",
            refresh_token: "ref-ana-2",
            token_type: "bearer",
            expires_in: 900,
          }),
        );
      }
      const auth = authOf(init);
      sent.push(auth);
      if (auth === `Bearer ${valid}`) return Promise.resolve(openWire(init));
      if (auth === "Bearer tok-ana-2") onRejected();
      return Promise.resolve(Response.json(null, { status: 401 }));
    });
    return sent;
  }
  beforeEach(() => {
    useUserStore.getState().setAuth({ userId: "ana", token: "tok-ana", refreshToken: "ref-ana" });
  });

  it("si la sesión ya tiene otro, no se cierra y la pregunta sale con ese", async () => {
    const sent = accepts("tok-ana-3", () =>
      useUserStore.getState().setTokens({ token: "tok-ana-3", refreshToken: "ref-ana-3" }),
    );
    const { id, turn } = ask("hola", "b-7");
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("dale");
    wire(0).done("b-7");
    await turn;
    expect(sent).toEqual(["Bearer tok-ana", "Bearer tok-ana-2", "Bearer tok-ana-3"]);
    expect(answerOf(id)).toMatchObject({ status: "done", text: "dale" });
    expect(useUserStore.getState()).toMatchObject({ userId: "ana", token: "tok-ana-3" });
  });

  it("si es el que hay guardado, se cierra la sesión y no se insiste", async () => {
    const sent = accepts("ninguno", () => {});
    const { turn } = ask("hola", "b-7");
    await turn;
    expect(sent).toEqual(["Bearer tok-ana", "Bearer tok-ana-2"]);
    expect(useUserStore.getState().userId).toBeNull();
    expect(useChatStore.getState().sessions).toEqual({});
  });
});

describe("dos charlas a la vez", () => {
  /** El backend responde de a uno por persona: el segundo da 429, sin código. */
  const busy = () =>
    Promise.resolve(Response.json(null, { status: 429, headers: { "Retry-After": "5" } }));

  it("con otra respondiendo, el 429 lo dice y deja reintentar en segundos", async () => {
    const a = ask("a");
    await waitFor(() => expect(wires).toHaveLength(1));
    vi.stubGlobal("fetch", busy);
    const b = ask("b");
    await b.turn;
    expect(messagesOf(b.id)).toEqual([
      expect.objectContaining({ status: "error", errorCode: OTHER_TURN_CODE }),
    ]);
    const wait = (messagesOf(b.id)[0]?.retryAt ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(5000);
    // La que respondía ni se entera.
    wire(0).token("listo");
    wire(0).done("b-a");
    await a.turn;
    expect(answerOf(a.id)?.status).toBe("done");
  });

  it("sin ninguna otra en curso, el 429 es el límite de siempre", async () => {
    vi.stubGlobal("fetch", busy);
    const { id, turn } = ask();
    await turn;
    expect(messagesOf(id)[0]?.errorCode).toBe("rate_limited");
  });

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
    await settle();
    deleteConversation(id);
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    expect(useChatStore.getState().messages[id]).toBeUndefined();
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBeNull();
    // El borrado se guardó aunque hubiera un turno abierto.
    const saved = JSON.parse(savedChats()).state;
    expect(saved.sessions[id]).toBeUndefined();
    expect(saved.messages[id]).toBeUndefined();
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
    localStorage.setItem("ynara.chats", saved);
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
    expect(localStorage.getItem("ynara.chats")).toBe(saved);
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

  it("si la cuenta cambia sin vaciar las charlas, el turno se corta y las charlas se van", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("para ana");
    await waitFor(() => expect(answerOf(id)?.text).toBe("para ana"));
    useUserStore.getState().setAuth({ userId: "beto", token: "tok-beto" });
    expect(wire(0).request.signal?.aborted).toBe(true);
    await expect(turn).resolves.toEqual({ started: true, finishReason: null });
    // Las de ana no quedan a la vista de beto, ni se guarda lo que había llegado.
    expect(useChatStore.getState().sessions).toEqual({});
    expect(savedChats()).not.toContain("para ana");
  });

  /** Otra pestaña cerró la sesión de ana y entró como beto; los avisos no llegaron. */
  function betoInOtherTab() {
    const saved = JSON.stringify({
      state: { sessions: {}, messages: {}, owner: "beto" },
      version: 0,
    });
    localStorage.setItem("ynara.chats", saved);
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({ state: { userId: "beto", token: "tok-beto" }, version: 0 }),
    );
    return saved;
  }

  it.each([
    ["la cuenta y después las charlas", ["ynara.user", "ynara.chats"]],
    ["las charlas y después la cuenta", ["ynara.chats", "ynara.user"]],
  ])("un turno que cierra antes de los avisos no guarda lo de ana (llegan %s)", async (_, keys) => {
    const { turn } = ask("lo de ana");
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    const saved = betoInOtherTab();
    wire(0).token("para ana");
    wire(0).done("b-1");
    await turn;
    expect(savedChats()).toBe(saved);
    for (const key of keys) {
      window.dispatchEvent(new StorageEvent("storage", { key }));
      expect(savedChats()).toBe(saved);
    }
    expect(useUserStore.getState().userId).toBe("beto");
    expect(useChatStore.getState().sessions).toEqual({});
    useChatStore.getState().createSession("vida");
    expect(savedChats()).not.toContain("ana");
  });

  it.each([
    ["la cuenta y después las charlas", ["ynara.user", "ynara.chats"]],
    ["las charlas y después la cuenta", ["ynara.chats", "ynara.user"]],
  ])("con la respuesta llegando tampoco (llegan %s)", async (_, keys) => {
    const { turn } = ask("lo de ana");
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("para ana");
    await settle();
    const saved = betoInOtherTab();
    for (const key of keys) window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(savedChats()).toBe(saved);
    expect(useChatStore.getState().sessions).toEqual({});
  });

  it("las sesiones del backend siguen a la cuenta, y una pestaña atrasada no vacía las de la nueva", () => {
    const key = "ynara.chat.backendSessions";
    const backend = useBackendSessionStore.getState();
    backend.setBackendSessionId("de-ana", "b-ana");
    betoInOtherTab();
    const ofBeto = JSON.stringify({
      state: { byLocalId: { "de-beto": "b-beto" }, owner: "beto" },
      version: 0,
    });
    localStorage.setItem(key, ofBeto);
    // Todavía no llegó el aviso: esta pestaña cree que sigue ana.
    backend.reset();
    expect(localStorage.getItem(key)).toBe(ofBeto);
    window.dispatchEvent(new StorageEvent("storage", { key: "ynara.user" }));
    expect(useBackendSessionStore.getState().byLocalId).toEqual({ "de-beto": "b-beto" });
    backend.setBackendSessionId("otra", "b-2");
    expect(JSON.parse(localStorage.getItem(key) ?? "").state).toEqual({
      byLocalId: { "de-beto": "b-beto", otra: "b-2" },
      owner: "beto",
    });
  });

  it("al cerrar la sesión, las charlas se vacían antes de que la cuenta se vaya", () => {
    ask("lo de ana");
    const order: string[] = [];
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key === "ynara.chats") order.push(value.includes("ana") ? "charlas con algo" : "charlas");
      if (key === "ynara.user" && value.includes('"userId":null')) order.push("cuenta");
    });
    clearWebSession(undefined, { revokeRemote: false });
    setItem.mockRestore();
    expect(order.at(0)).toMatch(/^charlas/);
    expect(order.filter((x) => x === "cuenta")).not.toHaveLength(0);
    expect(order.indexOf("cuenta")).toBeGreaterThan(0);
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
    expect(setItem.mock.calls.filter(([key]) => key === "ynara.chats")).toHaveLength(0);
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
    window.dispatchEvent(new StorageEvent("storage", { key: "ynara.chats" }));
    wire(1).done("b-1");
    await last;
    expect(messagesOf(id)).toHaveLength(114);
    const saved = JSON.parse(savedChats()).state.messages[id];
    expect(saved).toHaveLength(100);
    expect(saved.at(-1)).toMatchObject({ status: "done", text: "respuesta final" });
  });
});

describe("dos pestañas", () => {
  /** Otra pestaña de ana: su propio store, sobre el mismo almacenamiento. */
  const openOther = () =>
    createChatStore(clientStorage, { current: () => "ana", saved: () => "ana" });
  /** Le llega a esta el aviso de que la otra escribió. */
  const heard = () => window.dispatchEvent(new StorageEvent("storage", { key: "ynara.chats" }));

  it("una charla nueva de la otra aparece acá y la próxima escritura no la pisa", () => {
    const mine = useChatStore.getState().createSession("vida");
    const other = openOther();
    const theirs = other.getState().createSession("vida");
    other.getState().appendUserMessage(theirs, "desde la otra");
    useChatStore.getState().appendUserMessage(mine, "hola");
    expect(savedChats()).toContain("desde la otra");
    heard();
    expect(messagesOf(theirs)).toHaveLength(1);
  });

  it("en la misma charla, las respuestas de las dos quedan en las dos", async () => {
    const { id, turn } = ask("de acá");
    await waitFor(() => expect(wires).toHaveLength(1));
    await settle();
    const other = openOther();
    const chat = other.getState();
    const question = chat.appendUserMessage(id, "de la otra");
    const answer = chat.startAssistantStream(id, question);
    chat.acceptAssistantStream(id, question, answer, "b-1");
    chat.appendStreamDelta(id, answer, "respuesta de la otra");
    chat.finishAssistantStream(id, answer, { finishReason: "stop" });
    wire(0).token("respuesta de acá");
    wire(0).done("b-1");
    await turn;
    heard();
    void other.persist.rehydrate();
    const texts = messagesOf(id).map((m) => m.text);
    expect([...texts].sort()).toEqual(
      ["de acá", "respuesta de acá", "de la otra", "respuesta de la otra"].sort(),
    );
    expect(texts.indexOf("respuesta de acá")).toBe(texts.indexOf("de acá") + 1);
    expect(other.getState().messages[id]?.map((m) => m.text)).toEqual(texts);
    expect(
      JSON.parse(savedChats()).state.messages[id].map((m: { text: string }) => m.text),
    ).toEqual(texts);
  });

  it("un turno que la otra dejó abierto se asienta solo, pasado el plazo", async () => {
    vi.useFakeTimers();
    try {
      const other = openOther();
      const chat = other.getState();
      const id = chat.createSession("vida");
      const question = chat.appendUserMessage(id, "hola");
      chat.acceptAssistantStream(id, question, chat.startAssistantStream(id, question), "b-9");
      heard();
      expect(answerOf(id)?.status).toBe("streaming");
      vi.advanceTimersByTime(TURN_GRACE_MS + 1);
      expect(messagesOf(id)).toEqual([
        expect.objectContaining({ id: question, status: "error", replaceOnResend: "b-9" }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mientras el turno sigue acá, la otra lo sabe aunque tarde más que el plazo", async () => {
    vi.useFakeTimers();
    try {
      const { id, turn } = ask();
      await vi.advanceTimersByTimeAsync(0);
      wire(0).token("va ");
      await vi.advanceTimersByTimeAsync(TURN_GRACE_MS * 3);
      expect(openOther().getState().messages[id]).toEqual([
        expect.objectContaining({ status: "done" }),
        expect.objectContaining({ status: "streaming", text: "va " }),
      ]);
      wire(0).done("b-1");
      await turn;
      const before = savedChats();
      await vi.advanceTimersByTimeAsync(TURN_BEAT_MS * 2);
      expect(savedChats()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si la otra está respondiendo en esta misma charla, el 429 lo dice", async () => {
    const id = useChatStore.getState().createSession("vida");
    const other = openOther();
    const theirs = other.getState().appendUserMessage(id, "de la otra");
    const answer = other.getState().startAssistantStream(id, theirs);
    other.getState().acceptAssistantStream(id, theirs, answer, "b-1");
    heard();
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(null, { status: 429 })));
    const question = useChatStore.getState().appendUserMessage(id, "de acá");
    await startTurn(id, { text: "de acá", mode: "vida", session_id: "b-1" }, question);
    expect(messagesOf(id).find((m) => m.id === question)?.errorCode).toBe(OTHER_TAB_CODE);
  });

  it("no toca la respuesta que está llegando acá", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    wire(0).token("en ");
    await waitFor(() => expect(answerOf(id)?.text).toBe("en "));
    openOther().getState().createSession("vida");
    heard();
    openOther().getState().createSession("vida");
    heard();
    wire(0).token("vivo");
    wire(0).done("b-1");
    await turn;
    expect(answerOf(id)).toMatchObject({ status: "done", text: "en vivo" });
  });

  it("una charla borrada en la otra se va de acá y corta su turno", async () => {
    const { id, turn } = ask();
    await waitFor(() => expect(wires).toHaveLength(1));
    openOther().getState().deleteSession(id);
    heard();
    expect(wire(0).request.signal?.aborted).toBe(true);
    await turn;
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
  });
});
