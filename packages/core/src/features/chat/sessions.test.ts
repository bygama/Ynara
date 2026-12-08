import { beforeEach, describe, expect, it } from "vitest";
import { createBackendSessionStore } from "./backendSessions";
import { pruneChatHistory } from "./persistence";
import {
  type ChatSessionMeta,
  createChatStore,
  MAX_PINNED_SESSIONS,
  SESSION_TITLE_MAX_LENGTH,
} from "./store";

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

describe("conversaciones: renombrar, fijar y borrar", () => {
  let store: ReturnType<typeof createChatStore>;

  beforeEach(() => {
    store = createChatStore(memoryStorage());
  });

  it("renombrar guarda el título sin espacios de más, sin tocar la fecha", () => {
    const id = store.getState().createSession("vida");
    const before = store.getState().sessions[id]?.updatedAt;
    expect(store.getState().renameSession(id, "  El viaje a Salta  ")).toBe("done");
    expect(store.getState().sessions[id]?.title).toBe("El viaje a Salta");
    expect(store.getState().sessions[id]?.updatedAt).toBe(before);
  });

  it("un título en blanco o igual no cambia nada; uno muy largo se rechaza", () => {
    const id = store.getState().createSession("vida");
    store.getState().renameSession(id, "Salta");
    expect(store.getState().renameSession(id, "   ")).toBe("none");
    expect(store.getState().renameSession(id, "Salta")).toBe("none");
    expect(store.getState().renameSession(id, "x".repeat(SESSION_TITLE_MAX_LENGTH + 1))).toBe(
      "tooLong",
    );
    expect(store.getState().sessions[id]?.title).toBe("Salta");
  });

  it("fija y desfija; pasado el tope no fija más", () => {
    const ids = Array.from({ length: MAX_PINNED_SESSIONS + 1 }, () =>
      store.getState().createSession("vida"),
    );
    for (const id of ids.slice(0, MAX_PINNED_SESSIONS)) {
      expect(store.getState().setSessionPinned(id, true)).toBe(true);
    }
    const last = ids[MAX_PINNED_SESSIONS] as string;
    expect(store.getState().setSessionPinned(last, true)).toBe(false);
    expect(store.getState().sessions[last]?.pinned).toBeFalsy();

    const first = ids[0] as string;
    store.getState().setSessionPinned(first, false);
    expect(store.getState().sessions[first]?.pinned).toBeFalsy();
    expect(store.getState().setSessionPinned(last, true)).toBe(true);
  });

  it("borrar saca la sesión y sus mensajes", () => {
    const keep = store.getState().createSession("vida");
    const gone = store.getState().createSession("estudio");
    store.getState().appendUserMessage(gone, "algo");
    store.getState().deleteSession(gone);
    expect(store.getState().sessions[gone]).toBeUndefined();
    expect(store.getState().messages[gone]).toBeUndefined();
    expect(store.getState().sessions[keep]).toBeDefined();
  });

  it("la poda del historial guarda siempre las fijadas", () => {
    const sessions: Record<string, ChatSessionMeta> = {
      old: { id: "old", mode: "vida", createdAt: 0, updatedAt: 1, pinned: true },
      a: { id: "a", mode: "vida", createdAt: 0, updatedAt: 3 },
      b: { id: "b", mode: "vida", createdAt: 0, updatedAt: 2 },
    };
    const pruned = pruneChatHistory(sessions, {}, 2);
    expect(Object.keys(pruned.sessions).sort()).toEqual(["a", "old"]);
  });
});

describe("mapeo al backend al borrar", () => {
  it("olvida el id del backend de una sesión borrada", () => {
    const backend = createBackendSessionStore(memoryStorage());
    backend.getState().setBackendSessionId("local-1", "backend-1");
    backend.getState().forgetBackendSessionId("local-1");
    expect(backend.getState().getBackendSessionId("local-1")).toBeNull();
  });
});
