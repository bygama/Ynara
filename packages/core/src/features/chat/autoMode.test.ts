import type { Mode } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it } from "vitest";
import { createBackendSessionStore } from "./backendSessions";
import { pruneChatHistory } from "./persistence";
import { createChatStore, displayMode } from "./store";
import { chatTurnTarget } from "./turnTarget";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

/** Un turno entero por streaming: pregunta, respuesta y `done` con `mode`. */
function streamTurn(store: ReturnType<typeof createChatStore>, sessionId: string, mode: Mode) {
  const s = store.getState();
  const userId = s.appendUserMessage(sessionId, "hola");
  const assistantId = s.startAssistantStream(sessionId, userId);
  s.appendStreamDelta(sessionId, assistantId, "respuesta");
  s.finishAssistantStream(sessionId, assistantId, { finishReason: "stop", mode });
  return assistantId;
}

describe("modo automático en el store", () => {
  let store: ReturnType<typeof createChatStore>;

  beforeEach(() => {
    store = createChatStore(memoryStorage());
  });

  it("una conversación en «Automático» anota el modo de cada respuesta y la sigue", () => {
    const id = store.getState().createSession("productividad", { auto: true });
    const first = streamTurn(store, id, "vida");
    const second = streamTurn(store, id, "bienestar");

    const messages = store.getState().messages[id] ?? [];
    expect(messages.find((m) => m.id === first)).toMatchObject({ mode: "vida", auto: true });
    expect(messages.find((m) => m.id === second)).toMatchObject({ mode: "bienestar", auto: true });
    // Una sola conversación local, en el modo de la última respuesta.
    expect(Object.keys(store.getState().sessions)).toEqual([id]);
    expect(store.getState().sessions[id]).toMatchObject({ mode: "bienestar", requestMode: "auto" });
  });

  it("la marca de automática sale del pedido, no de lo elegido mientras llegaba", () => {
    const id = store.getState().createSession("vida", { auto: true });
    const s = store.getState();
    const userId = s.appendUserMessage(id, "hola");
    const assistantId = s.startAssistantStream(id, userId);
    // Mientras llega la respuesta, la persona elige Estudio para lo que sigue.
    s.setSessionMode(id, "estudio");
    s.finishAssistantStream(id, assistantId, { finishReason: "stop", mode: "vida", auto: true });
    const answer = store.getState().messages[id]?.find((m) => m.id === assistantId);
    expect(answer).toMatchObject({ mode: "vida", auto: true });
  });

  it("en un modo elegido la respuesta guarda su modo, sin marcarse automática", () => {
    const id = store.getState().createSession("estudio");
    const answer = streamTurn(store, id, "estudio");
    const message = store.getState().messages[id]?.find((m) => m.id === answer);
    expect(message?.mode).toBe("estudio");
    expect(message?.auto).toBeUndefined();
  });

  it("la respuesta no streaming también guarda el modo y la sesión lo sigue", () => {
    const id = store.getState().createSession("vida", { auto: true });
    const userId = store.getState().appendUserMessage(id, "hola");
    store.getState().applyChatResponse(id, userId, {
      text: "hola",
      actions: [],
      session_id: "b-1",
      finish_reason: "stop",
      mode: "estudio",
    });
    expect(store.getState().messages[id]?.at(-1)).toMatchObject({ mode: "estudio", auto: true });
    expect(store.getState().sessions[id]?.mode).toBe("estudio");
  });

  it("el modo de cada respuesta se persiste", () => {
    const id = store.getState().createSession("vida", { auto: true });
    streamTurn(store, id, "bienestar");
    const { sessions, messages } = store.getState();
    const persisted = pruneChatHistory(sessions, messages);
    expect(persisted.sessions[id]?.requestMode).toBe("auto");
    expect(persisted.messages[id]?.at(-1)).toMatchObject({ mode: "bienestar", auto: true });
  });

  it("elegir un modo cambia los próximos mensajes; una respuesta en curso no lo pisa", () => {
    const id = store.getState().createSession("vida", { auto: true });
    store.getState().setSessionMode(id, "estudio");
    expect(store.getState().sessions[id]).toMatchObject({ mode: "vida", requestMode: "estudio" });
    expect(displayMode(store.getState().sessions[id] ?? { mode: "vida" })).toBe("estudio");

    // Una respuesta que estaba en camino llega en Vida: la elección sigue.
    streamTurn(store, id, "vida");
    expect(store.getState().sessions[id]).toMatchObject({ mode: "vida", requestMode: "estudio" });

    // La primera respuesta en Estudio cumple la elección.
    streamTurn(store, id, "estudio");
    expect(store.getState().sessions[id]?.mode).toBe("estudio");
    expect(store.getState().sessions[id]?.requestMode).toBeUndefined();
  });

  it("volver a «Automático» lo deja marcado; elegir el modo que ya tiene no anota nada", () => {
    const id = store.getState().createSession("vida");
    store.getState().setSessionMode(id, "vida");
    expect(store.getState().sessions[id]?.requestMode).toBeUndefined();
    store.getState().setSessionMode(id, "auto");
    expect(store.getState().sessions[id]?.requestMode).toBe("auto");
    expect(displayMode(store.getState().sessions[id] ?? { mode: "vida" })).toBe("vida");
  });
});

describe("el mapeo al backend sigue a la sesión nueva de un turno automático", () => {
  it("una conversación local, con el id que devolvió el último turno", () => {
    const backend = createBackendSessionStore(memoryStorage());
    backend.getState().setBackendSessionId("local-1", "b-vida");
    // El backend eligió otro modo y abrió otra sesión: el `done` trae su id.
    backend.getState().setBackendSessionId("local-1", "b-bienestar");
    expect(backend.getState().getBackendSessionId("local-1")).toBe("b-bienestar");
    expect(Object.keys(backend.getState().byLocalId)).toEqual(["local-1"]);
  });
});

describe("chatTurnTarget", () => {
  const auto = { mode: "vida" as const, requestMode: "auto" as const };

  it("un turno nuevo en «Automático» sale con auto y la sesión que haya", () => {
    expect(chatTurnTarget(auto, "b-1", { autoEnabled: true })).toEqual({
      mode: "auto",
      session_id: "b-1",
    });
  });

  it("con «Automático» apagado sale en el modo de la conversación", () => {
    expect(chatTurnTarget(auto, "b-1", { autoEnabled: false })).toEqual({
      mode: "vida",
      session_id: "b-1",
    });
  });

  it("en «Automático», repetir, editar o seguir salen en auto, no en el modo de la respuesta", () => {
    // El mismo prompt que los turnos de la sesión (caché) y el backend decide el modo.
    for (const mode of ["vida", "estudio"] as const) {
      expect(chatTurnTarget(auto, "b-1", { autoEnabled: true, mode })).toEqual({
        mode: "auto",
        session_id: "b-1",
      });
    }
  });

  it("«Seguir» (pinned) sale en el modo de la respuesta aunque esté en «Automático»", () => {
    expect(chatTurnTarget(auto, "b-1", { autoEnabled: true, mode: "vida", pinned: true })).toEqual({
      mode: "vida",
      session_id: "b-1",
    });
    expect(
      chatTurnTarget(auto, "b-1", { autoEnabled: true, mode: "estudio", pinned: true }),
    ).toEqual({ mode: "estudio", session_id: null });
  });

  it("con «Automático» apagado, repetir sale en el modo de la respuesta", () => {
    expect(chatTurnTarget(auto, "b-1", { autoEnabled: false, mode: "vida" })).toEqual({
      mode: "vida",
      session_id: "b-1",
    });
  });

  it("un modo distinto del de la sesión del backend sale sin session_id (sin 409)", () => {
    expect(chatTurnTarget({ mode: "vida" }, "b-1", { autoEnabled: true, mode: "estudio" })).toEqual(
      { mode: "estudio", session_id: null },
    );
    expect(chatTurnTarget(auto, "b-1", { autoEnabled: false, mode: "estudio" })).toEqual({
      mode: "estudio",
      session_id: null,
    });
    expect(
      chatTurnTarget({ mode: "vida", requestMode: "estudio" }, "b-1", { autoEnabled: true }),
    ).toEqual({ mode: "estudio", session_id: null });
  });

  it("una conversación sin elección sale en su modo, como antes", () => {
    expect(chatTurnTarget({ mode: "vida" }, null, { autoEnabled: true })).toEqual({
      mode: "vida",
      session_id: null,
    });
  });
});
