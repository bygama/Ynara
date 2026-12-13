import { describe, expect, it } from "vitest";
import { createChatStore } from "./store";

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

function turn() {
  const store = createChatStore(memoryStorage());
  const sessionId = store.getState().createSession("vida");
  const userId = store.getState().appendUserMessage(sessionId, "¿Qué le regalo a Sofi?");
  const assistantId = store.getState().startAssistantStream(sessionId, userId);
  const message = () => store.getState().messages[sessionId]?.find((m) => m.id === assistantId);
  return { store, sessionId, assistantId, message };
}

describe("los recuerdos del turno (memory_refs del done)", () => {
  it("quedan en el mensaje, solo capa y referencia; las costumbres no se guardan", () => {
    const { store, sessionId, assistantId, message } = turn();
    store.getState().finishAssistantStream(sessionId, assistantId, {
      finishReason: "stop",
      memoryRefs: [
        { layer: "semantic", ref: "r-1" },
        { layer: "procedural", ref: "tono de voz" },
        { layer: "episodic", ref: "e-1" },
      ],
    });
    // La key de una costumbre es texto libre: no se persiste en el dispositivo.
    expect(message()?.memoryRefs).toEqual([
      { layer: "semantic", ref: "r-1" },
      { layer: "episodic", ref: "e-1" },
    ]);
  });

  it("sin recuerdos (o un backend anterior, que manda []) el mensaje no los lleva", () => {
    const { store, sessionId, assistantId, message } = turn();
    store.getState().finishAssistantStream(sessionId, assistantId, { memoryRefs: [] });
    expect(message()?.memoryRefs).toBeUndefined();
  });

  it("un turno degradado no guarda recuerdos", () => {
    const { store, sessionId, assistantId, message } = turn();
    store.getState().finishAssistantStream(sessionId, assistantId, {
      finishReason: "degraded",
      memoryRefs: [{ layer: "semantic", ref: "r-1" }],
    });
    expect(message()?.status).toBe("degraded");
    expect(message()?.memoryRefs).toBeUndefined();
  });
});
