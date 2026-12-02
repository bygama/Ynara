import { describe, expect, it } from "vitest";
import { spokenReply } from "./spokenReply";
import type { ChatUiMessage } from "./store";

const user: ChatUiMessage = { id: "u1", role: "user", text: "¿Qué tengo hoy?", status: "done" };
const reply = (overrides: Partial<ChatUiMessage> = {}): ChatUiMessage => ({
  id: "a1",
  role: "assistant",
  text: "Tenés dos reuniones.",
  status: "done",
  ...overrides,
});

describe("spokenReply", () => {
  it("lee la respuesta a ese mensaje cuando el stream cerró con done", () => {
    expect(spokenReply([user, reply()], "u1", "stop")).toBe("Tenés dos reuniones.");
  });

  it("no lee nada si el stream terminó sin done (texto posiblemente truncado)", () => {
    expect(spokenReply([user, reply()], "u1", null)).toBeNull();
  });

  it("no lee un turno degradado", () => {
    expect(spokenReply([user, reply()], "u1", "degraded")).toBeNull();
  });

  it("solo lee una respuesta completa: no una cortada por largo ni un motivo desconocido", () => {
    expect(spokenReply([user, reply()], "u1", "length")).toBeNull();
    expect(spokenReply([user, reply()], "u1", "max_iterations")).toBeNull();
    expect(spokenReply([user, reply()], "u1", "algo_nuevo")).toBeNull();
  });

  it("no lee un turno con error, cancelado o vacío", () => {
    expect(spokenReply([user, reply({ status: "error" })], "u1", "stop")).toBeNull();
    expect(spokenReply([user, reply({ status: "canceled" })], "u1", "stop")).toBeNull();
    expect(spokenReply([user, reply({ text: "  " })], "u1", "stop")).toBeNull();
  });

  it("toma la respuesta que sigue a ese mensaje, no otra", () => {
    const earlier = reply({ id: "a0", text: "Respuesta vieja." });
    const messages = [earlier, user, reply()];
    expect(spokenReply(messages, "u1", "stop")).toBe("Tenés dos reuniones.");
    expect(spokenReply(messages, "no-existe", "stop")).toBeNull();
  });
});
