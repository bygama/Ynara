import type { MemoryList } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  islands,
  layoutNet,
  type MemNode,
  memoryLinks,
  neighbors,
  SAME_CHAT,
  toNodes,
  topicOf,
} from "./net";
import { nodeMeta, sensitiveLabel, sourceOf } from "./present";

const USER = "00000000-0000-4000-8000-000000000000";
const S1 = "00000000-0000-4000-8000-0000000000a1";
const S2 = "00000000-0000-4000-8000-0000000000a2";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12)).toISOString();

function node(partial: Partial<MemNode> & { key: string; text: string; date: string }): MemNode {
  return {
    layer: "semantic",
    id: partial.key,
    ref: partial.key,
    sessionId: null,
    sensitive: false,
    retentionDays: null,
    ...partial,
  };
}

const LIST: MemoryList = {
  semantic: {
    total: 1,
    items: [
      {
        id: id(1),
        user_id: USER,
        content: "Rendís mejor a la mañana.",
        importance: 50,
        source_session_id: S1,
        created_at: day(3),
        updated_at: day(3),
      },
    ],
  },
  episodic: {
    total: 1,
    items: [
      {
        id: id(2),
        user_id: USER,
        session_id: S1,
        summary: "Te sentiste con ansiedad antes del parcial.",
        is_sensitive: true,
        retention_days: 30,
        occurred_at: day(5),
        topics: {},
        created_at: day(5),
        updated_at: day(5),
      },
    ],
  },
  procedural: {
    total: 1,
    items: [
      {
        id: id(3),
        user_id: USER,
        key: "foco_horario",
        value: { franja: "mañana" },
        confidence: 0.8,
        last_reinforced_at: day(1),
        stale: false,
        created_at: day(1),
        updated_at: day(1),
      },
    ],
  },
};

describe("toNodes", () => {
  it("aplana las tres capas con su charla, lo sensible y la retención, lo más nuevo primero", () => {
    const nodes = toNodes(LIST);
    expect(nodes.map((n) => n.layer)).toEqual(["episodic", "semantic", "procedural"]);
    const [moment, fact, habit] = nodes;
    expect(moment).toMatchObject({
      key: `episodic:${id(2)}`,
      sessionId: S1,
      sensitive: true,
      retentionDays: 30,
    });
    expect(fact).toMatchObject({ ref: id(1), sessionId: S1, sensitive: false });
    // La costumbre: la `key` es solo para la API; la clave y la URL usan el UUID.
    expect(habit).toMatchObject({
      key: `procedural:${id(3)}`,
      id: id(3),
      ref: "foco_horario",
      text: "Foco horario",
      sessionId: null,
    });
  });
});

describe("topicOf", () => {
  it("encuentra el tema por palabra clave, sin importar tildes ni mayúsculas", () => {
    expect(topicOf("Arrancá la TESIS por el capítulo 3")).toBe("Estudio");
    expect(topicOf("El cliente pidió la entrega el viernes")).toBe("Trabajo");
    expect(topicOf("Venís durmiendo poco")).toBe("Descanso");
    expect(topicOf("El cumple de tu hermana")).toBe("Tu gente");
    expect(topicOf("Te gusta el té verde")).toBeNull();
  });
});

describe("memoryLinks", () => {
  const a = node({ key: "a", text: "La tesis va por el capítulo 3", date: day(1), sessionId: S1 });
  const b = node({ key: "b", text: "Estudiás mejor de mañana", date: day(2), sessionId: S2 });
  const c = node({ key: "c", text: "Te cansa la oficina", date: day(3), sessionId: S1 });
  const d = node({ key: "d", text: "Te gusta el té verde", date: day(4), sessionId: null });

  it("une los del mismo tema por fecha y cruza temas solo por «Misma charla»", () => {
    const links = memoryLinks([a, b, c, d]);
    expect(links).toContainEqual({ a: "a", b: "b", why: "Estudio" });
    expect(links).toContainEqual({ a: "a", b: "c", why: SAME_CHAT });
    // Sin tema ni charla, queda suelto.
    expect(links.some((l) => l.a === "d" || l.b === "d")).toBe(false);
    // Un vínculo por par.
    const pairs = links.map((l) => [l.a, l.b].sort().join("|"));
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("los vecinos traen el porqué", () => {
    const links = memoryLinks([a, b, c, d]);
    expect(neighbors("a", links)).toEqual(
      expect.arrayContaining([
        { key: "b", why: "Estudio" },
        { key: "c", why: SAME_CHAT },
      ]),
    );
  });

  it("las islas son los temas: «Misma charla» no las funde", () => {
    const e = node({ key: "e", text: "Cerraste el parcial de estadística", date: day(5) });
    const nodes = [a, b, c, d, e];
    const groups = islands(nodes, memoryLinks(nodes));
    expect(groups).toEqual([{ keys: ["a", "b", "e"], name: "Estudio" }]);
  });
});

describe("layoutNet", () => {
  const nodes = Array.from({ length: 8 }, (_, i) =>
    node({ key: `n${i}`, text: i % 2 ? "tesis" : "trabajo", date: day(i + 1) }),
  );
  const box = { width: 340, height: 340, rest: 64, push: 2400 };

  it("da siempre el mismo dibujo, adentro de la caja", () => {
    const links = memoryLinks(nodes);
    const first = layoutNet(nodes, links, box);
    const second = layoutNet(nodes, links, box);
    expect([...first.entries()]).toEqual([...second.entries()]);
    for (const p of first.values()) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(box.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(box.height);
    }
  });

  it("un solo recuerdo va al centro", () => {
    const one = nodes.slice(0, 1);
    expect(layoutNet(one, [], box).get("n0")).toEqual({ x: 170, y: 170 });
  });
});

describe("rótulos", () => {
  it("lo sensible dice cuándo se borra", () => {
    expect(sensitiveLabel({ sensitive: true, retentionDays: 30 })).toBe(
      "Sensible · se borra a los 30 días",
    );
    expect(sensitiveLabel({ sensitive: false, retentionDays: 30 })).toBeNull();
  });

  it("el tipo y la fecha, y de dónde salió", () => {
    const now = new Date(2026, 11, 13, 10);
    const fact = node({ key: "x", text: "x", date: new Date(2026, 11, 10, 9).toISOString() });
    expect(nodeMeta(fact, now)).toBe("Hecho · hace 3 días");
    expect(sourceOf({ layer: "semantic", sessionId: S1 })).toBe("Me lo contaste en una charla.");
    expect(sourceOf({ layer: "procedural", sessionId: null })).toBe(
      "Lo fui notando con el tiempo.",
    );
  });
});
