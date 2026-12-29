import { describe, expect, it } from "vitest";
import { searchChats } from "./searchChats";
import type { ChatSessionMeta, ChatUiMessage } from "./store";

const session = (id: string, updatedAt: number): ChatSessionMeta => ({
  id,
  mode: "vida",
  createdAt: updatedAt,
  updatedAt,
});
const message = (id: string, role: "user" | "assistant", text: string): ChatUiMessage => ({
  id,
  role,
  text,
  status: "done",
});

const sessions = [session("vieja", 1), session("nueva", 2)];
const messages = {
  vieja: [message("a", "user", "Recomendame una película"), message("b", "assistant", "Va.")],
  nueva: [
    message("c", "user", "¿Qué hago hoy?"),
    message("d", "assistant", "Podés ver una **película** de José."),
  ],
};
const found = (query: string) =>
  searchChats(sessions, messages, query).map((r) => [r.session.id, r.hits.map((h) => h.messageId)]);

describe("searchChats", () => {
  it("encuentra sin tildes ni mayúsculas, la charla más reciente primero", () => {
    expect(found("PELICULA")).toEqual([
      ["nueva", ["d"]],
      ["vieja", ["a"]],
    ]);
    expect(found("jose")).toEqual([["nueva", ["d"]]]);
  });

  it("el pedazo sale del texto original, sin la sintaxis, con lo encontrado aparte", () => {
    const [hit] = searchChats(sessions, messages, "pelicula")[0]?.hits ?? [];
    expect(hit).toMatchObject({
      before: "Podés ver una ",
      match: "película",
      after: " de José.",
    });
  });

  it("si solo coincide el título, la charla sale sin mensajes", () => {
    const renamed = [{ ...session("vieja", 1), title: "Fin de semana" }];
    expect(searchChats(renamed, messages, "semana")).toMatchObject([
      { title: "Fin de semana", hits: [] },
    ]);
  });

  it("de cada charla, los tres más nuevos", () => {
    const many = Array.from({ length: 5 }, (_, i) => message(`m${i}`, "user", "mate"));
    const [result] = searchChats([session("s", 1)], { s: many }, "mate");
    expect(result?.hits.map((h) => h.messageId)).toEqual(["m4", "m3", "m2"]);
  });

  it("con una letra, o sin nada, no busca", () => {
    expect(found("p")).toEqual([]);
    expect(found("   ")).toEqual([]);
  });
});
