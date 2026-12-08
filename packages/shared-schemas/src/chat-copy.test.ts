import { describe, expect, it } from "vitest";
import { CHAT_PAUSED_COPY, chatErrorCopy, chatPausedCopy, chatResendRejected } from "./chat-copy";

describe("chatResendRejected", () => {
  it("reconoce los dos 409 de repetir o editar, y nada más", () => {
    expect(chatResendRejected("session_ended")).toBe(true);
    expect(chatResendRejected("turn_not_replaceable")).toBe(true);
    expect(chatResendRejected("rate_limited")).toBe(false);
    expect(chatResendRejected(undefined)).toBe(false);
  });

  it("un intercambio que no se puede reemplazar se manda como mensaje nuevo", () => {
    expect(chatErrorCopy("turn_not_replaceable")).toBe(
      "Ese mensaje no se puede cambiar. Mandalo como mensaje nuevo.",
    );
  });
});

describe("chatPausedCopy", () => {
  it("devuelve el copy honesto de 'IA no disponible'", () => {
    expect(chatPausedCopy()).toBe(CHAT_PAUSED_COPY);
  });

  it("es genérico-honesto: no menciona una causa concreta (sirve para pausa y overflow)", () => {
    const copy = chatPausedCopy().toLowerCase();
    expect(copy).toContain("no está disponible");
    // No debe atarse a una causa puntual (el proveedor de IA, un técnico) que sería
    // mentira en el caso de overflow.
    expect(copy).not.toContain("proveedor");
    expect(copy).not.toContain("técnico");
  });

  it("es distinto del copy de error (no es un fallo del turno)", () => {
    expect(chatPausedCopy()).not.toBe(chatErrorCopy(undefined));
    expect(chatPausedCopy()).not.toBe(chatErrorCopy("LlmTimeoutError"));
  });
});
