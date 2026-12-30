import { beforeEach, describe, expect, it } from "vitest";
import { useChatStore } from "../store";
import { recentConversations, unfinishedMark } from "./recents";

/** Una charla con una pregunta en camino. */
function ask() {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  const question = chat.appendUserMessage(id, "hola");
  return { chat, id, answer: chat.startAssistantStream(id, question) };
}
const markOf = (id: string) => unfinishedMark(useChatStore.getState().messages[id]);

beforeEach(() => {
  useChatStore.getState().reset();
});

describe("la marca de una charla cuyo último turno no terminó bien", () => {
  it("dice que quedó sin respuesta, y se va cuando llega una", () => {
    const { chat, id, answer } = ask();
    expect(markOf(id)).toBeNull();
    chat.failAssistantStream(id, answer, "rate_limited");
    expect(markOf(id)).toBe("Sin respuesta");
    const { sessions, messages } = useChatStore.getState();
    expect(recentConversations(sessions, messages, Date.now())[0]?.sub).toBe(
      "Sin respuesta · Vida · Hoy",
    );

    const question = messages[id]?.[0]?.id ?? "";
    const again = chat.startAssistantStream(id, question);
    chat.appendStreamDelta(id, again, "buenas");
    chat.finishAssistantStream(id, again);
    expect(markOf(id)).toBeNull();
  });

  it("con parte de la respuesta, dice que quedó incompleta", () => {
    const failed = ask();
    failed.chat.appendStreamDelta(failed.id, failed.answer, "a medi");
    failed.chat.failAssistantStream(failed.id, failed.answer);
    expect(markOf(failed.id)).toBe("Respuesta incompleta");

    const cut = ask();
    cut.chat.appendStreamDelta(cut.id, cut.answer, "a medi");
    cut.chat.cancelAssistantStream(cut.id, cut.answer, { left: true });
    expect(markOf(cut.id)).toBe("Respuesta incompleta");
  });

  it("lo que detuvo la persona no se marca", () => {
    const empty = ask();
    empty.chat.cancelAssistantStream(empty.id, empty.answer);
    expect(markOf(empty.id)).toBeNull();
    const partial = ask();
    partial.chat.appendStreamDelta(partial.id, partial.answer, "a medi");
    partial.chat.cancelAssistantStream(partial.id, partial.answer);
    expect(markOf(partial.id)).toBeNull();
  });
});
