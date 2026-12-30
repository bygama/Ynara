import type { MemoryList } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  degrees,
  dotRect,
  ISLAND_LEAD,
  islandRect,
  islands,
  labelRect,
  layoutBox,
  layoutNet,
  type MemNode,
  matchKeys,
  memoryLinks,
  neighbors,
  nodeLabel,
  nodeScale,
  placeIslands,
  placeLabels,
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
    editable: null,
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

/** Solo el lado de cada rótulo (sin el corrimiento de arriba y abajo). */
const sidesOf = (...args: Parameters<typeof placeLabels>) =>
  new Map([...placeLabels(...args)].map(([key, at]) => [key, at?.side ?? null]));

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
      text: "Foco horario: mañana",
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

  describe("lo sensible", () => {
    const text = "Hablaron de la ansiedad";
    const s = node({ key: "s", text, date: day(1), sessionId: S1, sensitive: true });
    const t = node({ key: "t", text, date: day(2), sessionId: S1, sensitive: true });

    it("no se une con nada, ni por tema ni por charla", () => {
      expect(memoryLinks([s, t])).toEqual([]);
      expect(memoryLinks([s, a])).toEqual([]);
    });

    it("no entra en ninguna isla, aunque llegue un vínculo", () => {
      expect(islands([s, t], [{ a: "s", b: "t", why: "Cómo estás" }])).toEqual([]);
    });

    it("no se ubica en el sector de su tema", () => {
      const box = { width: 340, height: 340, rest: 64, push: 2400 };
      const place = (words: string) =>
        layoutNet([a, c, node({ ...s, text: words })], [], box).get("s");
      expect(place("Hablaron de la tesis")).toEqual(place("Hablaron un rato"));
    });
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
    expect(sourceOf({ layer: "semantic", ref: "x", sessionId: S1 })).toBe(
      "Me lo contaste en una charla.",
    );
    expect(sourceOf({ layer: "procedural", ref: "foco_horario", sessionId: null })).toBe(
      "Lo fui notando con el tiempo.",
    );
    expect(sourceOf({ layer: "procedural", ref: "onboarding.dedication", sessionId: null })).toBe(
      "Me lo contaste al empezar.",
    );
  });
});

describe("net — lo nuevo de la red (lienzo, rótulos, búsqueda)", () => {
  it("la caja del dibujo crece con el lienzo y se achica con muchos recuerdos", () => {
    const small = layoutBox(340, 340, 12);
    const big = layoutBox(700, 720, 12);
    expect(big.rest).toBeGreaterThan(small.rest);
    expect(big.push).toBeGreaterThan(small.push);
    expect(layoutBox(700, 720, 60).rest).toBeLessThan(big.rest);
    // Un lienzo que todavía no se midió bien no da una caja ridícula.
    expect(layoutBox(10, 0, 5).width).toBe(240);
  });

  it("cuenta los vínculos de cada punto y el punto crece con tope", () => {
    const deg = degrees([
      { a: "a", b: "b", why: "x" },
      { a: "a", b: "c", why: "x" },
    ]);
    expect(deg.get("a")).toBe(2);
    expect(deg.get("b")).toBe(1);
    expect(deg.get("z")).toBeUndefined();
    expect(nodeScale(0)).toBe(1);
    expect(nodeScale(2)).toBeGreaterThan(nodeScale(1));
    expect(nodeScale(40)).toBe(nodeScale(5));
  });

  it("el rótulo son las primeras palabras, cortadas en palabra entera", () => {
    expect(nodeLabel("Estudio por bloques.")).toBe("Estudio por bloques");
    expect(nodeLabel("Rendís mejor estudiando a la mañana, antes de las once.")).toBe(
      "Rendís mejor estudiando a…",
    );
    expect(nodeLabel("  Muchos   espacios  ", 26)).toBe("Muchos espacios");
  });

  it("buscar en la red no distingue tildes ni mayúsculas; sin búsqueda, null", () => {
    const nodes = [
      node({ key: "a", text: "Querés viajar a Bariloche", date: day(1) }),
      node({ key: "b", text: "El parcial de Estadística", date: day(2) }),
    ];
    expect(matchKeys(nodes, "  ")).toBeNull();
    expect([...(matchKeys(nodes, "ESTADISTICA") ?? [])]).toEqual(["b"]);
    expect(matchKeys(nodes, "zzz")?.size).toBe(0);
  });

  it("los rótulos no se pisan: el que no entra queda sin dibujar", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = (key: string, x: number, y: number) => ({ key, x, y, width: 120, gap: 10 });
    // Dos puntos a la misma altura: el segundo miraría hacia el primero (afuera
    // es la izquierda en la mitad derecha), choca, y prueba del otro lado.
    const sides = sidesOf([item("a", 200, 100), item("b", 380, 100)], [], bounds);
    expect(sides.get("a")).toBe("right");
    expect(sides.get("b")).toBe("right");
    // Demasiado cerca para los dos: el segundo queda sin rótulo.
    expect(sidesOf([item("a", 200, 100), item("b", 260, 100)], [], bounds).get("b")).toBeNull();
    // A otra altura no hay choque.
    expect(sidesOf([item("a", 200, 100), item("b", 260, 140)], [], bounds).get("b")).toBe("right");
    // Encerrado entre otros dos: no entra.
    const crowded = sidesOf(
      [item("a", 100, 100), item("c", 360, 100), item("b", 230, 100)],
      [],
      bounds,
    );
    expect(crowded.get("b")).toBeNull();
    // El primero se dibuja siempre si se pide (`keep`), aunque choque con un nombre de isla.
    const wall = { x0: 0, y0: 0, x1: 600, y1: 400 };
    expect(sidesOf([item("a", 300, 100)], [wall], bounds).get("a")).toBeNull();
    expect(sidesOf([item("a", 300, 100)], [wall], bounds, { keep: 1 }).get("a")).not.toBeNull();
    // En la mitad derecha mira hacia afuera (a la izquierda), sin salirse del lienzo.
    expect(sidesOf([item("a", 560, 300)], [], bounds).get("a")).toBe("left");
  });

  it("un rótulo no pisa un punto ajeno ni se corta contra el borde de la ventana", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = (key: string, x: number, y: number) => ({ key, x, y, width: 120, gap: 10 });
    // El elegido (un diamante grande) justo debajo del rótulo de «a» a la derecha:
    // el rótulo pasa al otro lado; el punto propio no cuenta.
    const dots = [
      { key: "a", rect: dotRect(250, 100, 8) },
      { key: "sel", rect: dotRect(280, 110, 18) },
    ];
    expect(sidesOf([item("a", 250, 100)], [], bounds).get("a")).toBe("right");
    expect(sidesOf([item("a", 250, 100)], [], bounds, { dots }).get("a")).toBe("left");
    // Con la vista movida, la ventana es otra: lo que no entra entero no se dibuja.
    const panned = { x0: 150, y0: 50, x1: 750, y1: 450 };
    expect(sidesOf([item("a", 100, 100)], [], panned).get("a")).toBeNull();
    expect(sidesOf([item("a", 200, 100)], [], panned).get("a")).toBe("right");
    // Ni por arriba ni por abajo.
    expect(sidesOf([item("a", 300, 55)], [], panned).get("a")).toBeNull();
  });

  it("lo que se mira va siempre: si a los costados no entra, arriba o abajo del punto", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = { key: "hot", x: 300, y: 200, width: 120, gap: 16 };
    // Un punto vecino a cada costado: el rótulo sube.
    const dots = [
      { key: "l", rect: dotRect(250, 200, 10) },
      { key: "r", rect: dotRect(350, 200, 10) },
    ];
    expect(sidesOf([item], [], bounds, { keep: 1, dots }).get("hot")).toBe("above");
    // Sin `keep`, no se dibuja.
    expect(sidesOf([item], [], bounds, { dots }).get("hot")).toBeNull();
    // Arriba: centrado y a `gap - LABEL_VERTICAL_TUCK` del punto.
    expect(labelRect(item, "above", 18)).toEqual({ x0: 240, y0: 170, x1: 360, y1: 188 });
  });

  it("lo que se mira no pisa un punto encendido si hay lugar: arriba, abajo o corrido", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = { key: "hot", x: 300, y: 200, width: 120, gap: 16 };
    // Vecinos a los costados, uno justo abajo y otro arriba a la derecha: el
    // rótulo va arriba, corrido a la izquierda para dejar afuera el de arriba.
    const dots = [
      { key: "l", rect: dotRect(250, 200, 10) },
      { key: "r", rect: dotRect(350, 200, 10) },
      { key: "u", rect: dotRect(340, 180, 6) },
      { key: "d", rect: dotRect(300, 220, 6) },
    ];
    const at = placeLabels([item], [], bounds, { keep: 1, dots }).get("hot");
    expect(at).not.toBeNull();
    if (!at) return;
    const r = labelRect(item, at.side, 18, at.dx);
    expect(
      dots.some(
        (d) => d.rect.x0 < r.x1 && r.x0 < d.rect.x1 && d.rect.y0 < r.y1 && r.y0 < d.rect.y1,
      ),
    ).toBe(false);
    expect(at.side).toBe("above");
    expect(at.dx).toBeLessThan(0);
  });

  it("arriba o abajo, contra el borde, el rótulo se corre hacia adentro", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    // Pegado al borde derecho, con puntos a los dos costados.
    const item = { key: "hot", x: 580, y: 200, width: 120, gap: 16 };
    const dots = [
      { key: "l", rect: dotRect(530, 200, 10) },
      { key: "r", rect: dotRect(596, 200, 3) },
    ];
    const at = placeLabels([item], [], bounds, { keep: 1, dots }).get("hot");
    expect(at?.side).toBe("above");
    const r = labelRect(item, "above", 18, at?.dx ?? 0);
    expect(r.x1).toBeLessThanOrEqual(600);
    expect(r.x0).toBeGreaterThanOrEqual(0);
  });

  it("sin ningún lugar libre, lo que se mira va donde menos tapa", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = { key: "hot", x: 300, y: 200, width: 120, gap: 16 };
    // Un muro de puntos chicos alrededor y uno grande a la izquierda.
    const dots = [
      { key: "big", rect: dotRect(220, 200, 18) },
      ...[150, 200, 250, 300, 350, 400, 450].flatMap((x) => [
        { key: `u${x}`, rect: dotRect(x, 176, 3) },
        { key: `d${x}`, rect: dotRect(x, 224, 3) },
      ]),
      { key: "r", rect: dotRect(380, 200, 3) },
    ];
    const at = placeLabels([item], [], bounds, { keep: 1, dots }).get("hot");
    expect(at?.side).toBe("right");
  });

  it("un punto bajado se evita si hay otro lugar, pero no deja a nadie sin rótulo", () => {
    const bounds = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const item = { key: "a", x: 250, y: 100, width: 120, gap: 10 };
    const dimRight = [{ key: "x", rect: dotRect(300, 100, 5), dim: true }];
    expect(placeLabels([item], [], bounds, { dots: dimRight }).get("a")?.side).toBe("left");
    const dimBoth = [...dimRight, { key: "y", rect: dotRect(200, 100, 5), dim: true }];
    expect(placeLabels([item], [], bounds, { dots: dimBoth }).get("a")?.side).toBe("right");
    // Lo buscado (`vertical`) prueba también arriba y abajo antes de pisarlo.
    expect(placeLabels([item], [], bounds, { dots: dimBoth, vertical: 1 }).get("a")?.side).toBe(
      "above",
    );
    // Un punto encendido, en cambio, no se pisa.
    const lit = [
      { key: "x", rect: dotRect(300, 100, 5) },
      { key: "y", rect: dotRect(200, 100, 5) },
    ];
    expect(placeLabels([item], [], bounds, { dots: lit }).get("a")).toBeNull();
  });

  it("el nombre de una isla no pisa un punto: se corre o no se dibuja", () => {
    const spot = {
      key: "t",
      size: 3,
      at: [
        { x: 200, y: 80 },
        { x: 200, y: 220 },
      ],
      width: 60,
    };
    expect(placeIslands([spot], [], 1).get("t")).toEqual({ x: 200, y: 80 });
    // Un punto ajeno donde iría arriba: va abajo.
    expect(placeIslands([spot], [dotRect(200, 76, 8)], 1).get("t")).toEqual({ x: 200, y: 220 });
    // Ocupado arriba y abajo: sin nombre.
    expect(
      placeIslands([spot], [dotRect(200, 76, 8), dotRect(190, 216, 8)], 1).get("t"),
    ).toBeNull();
    // Dos islas que se pisarían (o quedarían pegadas): la más grande elige primero.
    const small = { key: "s", size: 1, at: [{ x: 210, y: 82 }], width: 60 };
    const out = placeIslands([small, spot], [], 1);
    expect(out.get("t")).toEqual({ x: 200, y: 80 });
    expect(out.get("s")).toBeNull();
    // La caja lleva el diamante a la izquierda del texto, con su hueco.
    expect(islandRect(200, 80, 60, 1)).toEqual({
      x0: 200 - 30 - ISLAND_LEAD,
      y0: 66,
      x1: 230,
      y1: 85,
    });
  });
});
