import { describe, expect, it } from "vitest";
import type { ChatUiMessage } from "./store";
import { transcript } from "./transcript";

describe("transcript", () => {
  it("lo que dijo cada quien, sin razonamiento, recuerdos ni turnos sin respuesta", () => {
    const messages: ChatUiMessage[] = [
      {
        id: "q",
        role: "user",
        text: "¿Qué tengo mañana?",
        status: "done",
        at: new Date(2026, 11, 29, 9).getTime(),
      },
      {
        id: "a",
        role: "assistant",
        text: "**Dentista** a las 19.",
        status: "done",
        reasoning: "pensamiento privado",
      },
      { id: "q2", role: "user", text: "> a las 19\n\n¿Y pasado?", status: "done" },
      { id: "a2", role: "assistant", text: "", status: "degraded" },
    ];
    expect(transcript("Mi semana", messages)).toBe(
      "Mi semana\n29 de diciembre de 2026\n\nVos: ¿Qué tengo mañana?\n\nYnara: Dentista a las 19.\n\nVos: «a las 19» ¿Y pasado?",
    );
  });
});
