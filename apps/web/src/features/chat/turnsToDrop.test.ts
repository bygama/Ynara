import { describe, expect, it } from "vitest";
import type { ChatUiMessage } from "./store";
import { resendPlan, turnsToDrop } from "./turnsToDrop";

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

describe("turnsToDrop — lo que el backend no guardó", () => {
  it("una pregunta cuya respuesta degradó no cuenta", () => {
    const degraded = [
      m("q1", "user"),
      m("a1", "assistant"),
      m("q2", "user"),
      m("a2", "assistant", "degraded"),
      m("q3", "user"),
      m("a3", "assistant"),
    ];
    expect(turnsToDrop(degraded, "q1")).toBe(2);
    expect(turnsToDrop(degraded, "q2")).toBe(1);
  });

  it("una respuesta que falló a la mitad tampoco", () => {
    const failed = [
      m("q1", "user"),
      m("a1", "assistant"),
      m("q2", "user"),
      m("a2", "assistant", "error"),
    ];
    expect(turnsToDrop(failed, "q1")).toBe(1);
  });

  it("una respuesta cortada no cuenta: pudo no guardarse, o guardarse en otra sesión", () => {
    const stopped = [
      m("q1", "user"),
      m("a1", "assistant"),
      m("q2", "user"),
      m("a2", "assistant", "canceled"),
    ];
    // Editar q2 no tiene que borrar q1/a1, que la persona sigue viendo.
    expect(turnsToDrop(stopped, "q2")).toBe(0);
    expect(resendPlan(stopped, "q2", "s1")).toEqual({ kind: "replace", drop: 0, mode: undefined });
  });

  it("una pregunta cortada antes de que llegara texto (sin respuesta) tampoco", () => {
    const noAnswer = [m("q1", "user"), m("a1", "assistant"), m("q2", "user")];
    expect(turnsToDrop(noAnswer, "q2")).toBe(0);
  });
});

describe("resendPlan", () => {
  const inSession = (id: string, backendSessionId: string, mode: "vida" | "estudio") =>
    ({ ...m(id, "assistant"), backendSessionId, mode }) satisfies ChatUiMessage;

  it("repetir la última olvida un turno en su sesión, en su modo", () => {
    const list = [m("q1", "user"), inSession("a1", "b1", "vida")];
    expect(resendPlan(list, "q1", "b1")).toEqual({ kind: "replace", drop: 1, mode: "vida" });
  });

  it("editar dentro de una misma sesión olvida k turnos", () => {
    const list = [
      m("q1", "user"),
      inSession("a1", "b1", "vida"),
      m("q2", "user"),
      inSession("a2", "b1", "vida"),
    ];
    expect(resendPlan(list, "q1", "b1")).toEqual({ kind: "replace", drop: 2, mode: "vida" });
  });

  it("una edición que cruza un cambio de sesión sale como mensaje nuevo, sin olvidar", () => {
    const list = [
      m("q1", "user"),
      inSession("a1", "b1", "vida"),
      m("q2", "user"),
      inSession("a2", "b2", "estudio"),
    ];
    expect(resendPlan(list, "q1", "b2")).toEqual({ kind: "append" });
    // La última sigue siendo de la sesión actual: se repite olvidando una.
    expect(resendPlan(list, "q2", "b2")).toEqual({ kind: "replace", drop: 1, mode: "estudio" });
  });

  it("respuestas sin sesión anotada cuentan como de la actual", () => {
    expect(resendPlan(thread, "q2", "b1")).toEqual({ kind: "replace", drop: 2, mode: undefined });
  });
});
