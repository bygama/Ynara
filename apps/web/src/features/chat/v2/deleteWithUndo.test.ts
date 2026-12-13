import { beforeEach, describe, expect, it } from "vitest";
import { useBackendSessionStore } from "../backendSessions";
import { type ChatUiMessage, useChatStore } from "../store";
import { deleteWithUndo, settleRestored } from "./deleteWithUndo";
import { recentConversations } from "./recents";

beforeEach(() => {
  useChatStore.getState().reset();
});

describe("deleteWithUndo", () => {
  it("borra la charla al toque y «Deshacer» la trae entera, con su sesión del backend", () => {
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const question = chat.appendUserMessage(id, "Recomendame una serie");
    chat.setMessageStatus(id, question, "done");
    useBackendSessionStore.getState().setBackendSessionId(id, "backend-1");
    const before = useChatStore.getState().messages[id];

    const { undo } = deleteWithUndo(id);
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    expect(useChatStore.getState().messages[id]).toBeUndefined();
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBeNull();

    undo();
    expect(useChatStore.getState().sessions[id]?.mode).toBe("vida");
    expect(useChatStore.getState().messages[id]).toEqual(before);
    expect(useBackendSessionStore.getState().getBackendSessionId(id)).toBe("backend-1");
  });
});

describe("recentConversations", () => {
  it("solo las charlas con algo adentro, la más reciente primero", () => {
    const chat = useChatStore.getState();
    const empty = chat.createSession("vida");
    const first = chat.createSession("estudio");
    chat.appendUserMessage(first, "Explicame derivadas");
    const { sessions, messages } = useChatStore.getState();
    const list = recentConversations(sessions, messages, Date.now());
    expect(list.map((c) => c.id)).toEqual([first]);
    expect(list[0]?.title).toBe("Explicame derivadas");
    expect(list[0]?.sub).toBe("Estudio · Hoy");
    expect(list.some((c) => c.id === empty)).toBe(false);
  });
});

describe("deleteWithUndo, los bordes", () => {
  it("después de forget, undo no trae nada", () => {
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    chat.appendUserMessage(id, "Hola");
    const { undo, forget } = deleteWithUndo(id);
    forget();
    undo();
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    expect(useChatStore.getState().messages[id]).toBeUndefined();
  });

  it("un segundo «Deshacer» no hace nada", () => {
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    chat.appendUserMessage(id, "Hola");
    const { undo } = deleteWithUndo(id);
    undo();
    useChatStore.getState().appendUserMessage(id, "Otra");
    undo();
    expect(useChatStore.getState().messages[id]).toHaveLength(2);
  });

  it("una charla borrada con la respuesta en camino vuelve asentada, sin nada «llegando»", () => {
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const question = chat.appendUserMessage(id, "Contame algo");
    const answer = chat.startAssistantStream(id, question);
    chat.appendStreamDelta(id, answer, "Había una vez");
    const { undo } = deleteWithUndo(id);
    undo();
    const restored = useChatStore.getState().messages[id] ?? [];
    expect(restored.some((m) => m.status === "streaming" || m.status === "sending")).toBe(false);
    expect(restored.find((m) => m.id === answer)?.status).toBe("error");
    expect(restored.find((m) => m.id === answer)?.text).toBe("Había una vez");
  });

  it("el lugar vacío de una respuesta que no llegó no vuelve", () => {
    const message = (over: Partial<ChatUiMessage>): ChatUiMessage => ({
      id: "m",
      role: "assistant",
      text: "",
      status: "streaming",
      ...over,
    });
    expect(settleRestored([message({})])).toEqual([]);
    expect(settleRestored([message({ role: "user", text: "Hola", status: "sending" })])).toEqual([
      message({ role: "user", text: "Hola", status: "error" }),
    ]);
  });
});
