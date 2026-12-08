import { describe, expect, it } from "vitest";
import type { ChatUiMessage } from "./store";
import { turnsToDrop } from "./turnsToDrop";

function m(id: string, role: ChatUiMessage["role"], status: ChatUiMessage["status"] = "done") {
  return { id, role, status, text: id } satisfies ChatUiMessage;
}

const thread = [
  m("q1", "user"),
  m("a1", "assistant"),
  m("q2", "user"),
  m("a2", "assistant"),
  m("q3", "user"),
  m("a3", "assistant"),
];

describe("turnsToDrop", () => {
  it("repetir la última respuesta olvida un turno", () => {
    expect(turnsToDrop(thread, "q3")).toBe(1);
  });

  it("editar la k-ésima pregunta desde el final olvida k turnos", () => {
    expect(turnsToDrop(thread, "q2")).toBe(2);
    expect(turnsToDrop(thread, "q1")).toBe(3);
  });

  it("una pregunta que falló no se guardó: no cuenta", () => {
    const withFailure = [...thread, m("q4", "user", "error")];
    expect(turnsToDrop(withFailure, "q2")).toBe(2);
  });

  it("un id que no es una pregunta del hilo no olvida nada", () => {
    expect(turnsToDrop(thread, "a2")).toBe(0);
    expect(turnsToDrop(thread, "nada")).toBe(0);
  });
});
