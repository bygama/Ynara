import { describe, expect, it } from "vitest";
import { groupConversations } from "./conversationGroups";
import type { ChatSessionMeta } from "./store";

// Lunes 8 de diciembre de 2026, 15:30 (hora local del navegador).
const NOW = new Date(2026, 11, 8, 15, 30).getTime();

function at(y: number, m: number, d: number, h = 10, min = 0): number {
  return new Date(y, m, d, h, min).getTime();
}

function session(id: string, updatedAt: number, pinned = false): ChatSessionMeta {
  return { id, mode: "vida", createdAt: updatedAt, updatedAt, ...(pinned ? { pinned } : {}) };
}

describe("grupos de conversaciones por día", () => {
  it("separa en Fijadas, Hoy, Ayer, Esta semana y después por mes, sin grupos vacíos", () => {
    const groups = groupConversations(
      [
        session("hoy", at(2026, 11, 8, 9, 5)),
        session("ayer", at(2026, 11, 7, 20)),
        session("jueves", at(2026, 11, 3)),
        session("diciembre", at(2026, 11, 1)),
        session("noviembre", at(2026, 10, 20)),
        session("viejo", at(2025, 10, 20)),
        session("fijada", at(2025, 0, 2), true),
      ],
      NOW,
    );
    expect(groups.map((g) => g.title)).toEqual([
      "Fijadas",
      "Hoy",
      "Ayer",
      "Esta semana",
      "Diciembre",
      "Noviembre",
      "Noviembre de 2025",
    ]);
    expect(groups.map((g) => g.items.map((i) => i.session.id))).toEqual([
      ["fijada"],
      ["hoy"],
      ["ayer"],
      ["jueves"],
      ["diciembre"],
      ["noviembre"],
      ["viejo"],
    ]);
  });

  it("cada fila dice cuándo, sin repetir lo que dice su grupo", () => {
    const groups = groupConversations(
      [
        session("hoy", at(2026, 11, 8, 9, 5)),
        session("ayer", at(2026, 11, 7, 20, 40)),
        session("jueves", at(2026, 11, 3)),
        session("noviembre", at(2026, 10, 20)),
        session("fijada-ayer", at(2026, 11, 7), true),
      ],
      NOW,
    );
    const when = Object.fromEntries(
      groups.flatMap((g) => g.items.map((i) => [i.session.id, i.when])),
    );
    expect(when).toEqual({
      hoy: "09:05",
      ayer: "20:40",
      jueves: "Jue",
      noviembre: "20",
      // En Fijadas el grupo no dice el día: lo dice la fila.
      "fijada-ayer": "Ayer",
    });
  });

  it("dentro de un grupo, la más reciente primero", () => {
    const groups = groupConversations(
      [session("temprano", at(2026, 11, 8, 8)), session("tarde", at(2026, 11, 8, 14))],
      NOW,
    );
    expect(groups[0]?.items.map((i) => i.session.id)).toEqual(["tarde", "temprano"]);
  });

  it("una fecha adelantada al reloj cuenta como hoy", () => {
    const groups = groupConversations([session("futuro", NOW + 60_000)], NOW);
    expect(groups[0]?.title).toBe("Hoy");
  });
});
