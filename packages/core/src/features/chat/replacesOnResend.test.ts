import { describe, expect, it } from "vitest";
import type { ChatUiMessage } from "./store";
import { replacesOnResend } from "./turnTarget";

let n = 0;
const message = (over: Partial<ChatUiMessage>): ChatUiMessage => {
  n += 1;
  return { id: `m${n}`, role: "user", text: "Sí", status: "done", ...over };
};
const answer = (over: Partial<ChatUiMessage> = {}) =>
  message({ role: "assistant", text: "dale", ...over });
const cut = (over: Partial<ChatUiMessage> = {}) =>
  message({ id: "cortada", status: "error", replaceOnResend: "b-1", ...over });

const replaces = (list: ChatUiMessage[], sessionId: string | null = "b-1") =>
  replacesOnResend(list, "cortada", sessionId);

describe("replacesOnResend", () => {
  it("reemplaza en la sesión de la marca, con a lo sumo la respuesta cortada después", () => {
    expect(replaces([cut()])).toBe(true);
    expect(replaces([cut(), answer({ status: "error" })])).toBe(true);
    expect(replaces([cut()], "b-2")).toBe(false);
    expect(replaces([cut()], null)).toBe(false);
    expect(replaces([cut({ replaceOnResend: undefined })])).toBe(false);
    expect(replaces([cut(), message({ text: "otra" }), answer()])).toBe(false);
  });

  it("sin saber si llegó, no arriesga la pregunta anterior si decía lo mismo", () => {
    const unsure = cut({ resendUnsure: true });
    expect(replaces([message({}), answer(), unsure])).toBe(false);
    expect(replaces([message({}), answer(), cut()])).toBe(true);
    expect(replaces([message({ text: "otra" }), answer(), unsure])).toBe(true);
    // La del medio falló y puede no estar allá: la que se compara es la de antes.
    const failed = message({ text: "otra", status: "error" });
    expect(replaces([message({}), answer(), failed, unsure])).toBe(false);
    // Más atrás, con otra contestada en el medio, no se la puede llevar.
    const between = [message({ text: "otra" }), answer()];
    expect(replaces([message({}), answer(), ...between, unsure])).toBe(true);
    // La primera de la charla no tiene anterior.
    expect(replaces([unsure])).toBe(true);
  });
});
