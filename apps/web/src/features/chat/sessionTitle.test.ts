import { describe, expect, it } from "vitest";
import { sessionTitle } from "./sessionTitle";
import type { ChatUiMessage } from "./store";

const msg = (role: ChatUiMessage["role"], text: string): ChatUiMessage => ({
  id: `${role}-${text}`,
  role,
  text,
  status: "done",
});

describe("sessionTitle", () => {
  it("es el primer mensaje de la persona, recortado", () => {
    expect(
      sessionTitle([
        msg("assistant", "Hola"),
        msg("user", "  Plan de la semana "),
        msg("user", "otro"),
      ]),
    ).toBe("Plan de la semana");
  });

  it("saltea los mensajes vacíos de la persona", () => {
    expect(sessionTitle([msg("user", "   "), msg("user", "Ahora sí")])).toBe("Ahora sí");
  });

  it("sin mensajes de la persona no hay título", () => {
    expect(sessionTitle([msg("assistant", "Hola")])).toBeNull();
    expect(sessionTitle(undefined)).toBeNull();
  });
});
