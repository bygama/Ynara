import { describe, expect, it } from "vitest";

import {
  RecapSchema,
  SuggestionSchema,
  SuggestionsResponseSchema,
  TaskCreateSchema,
  TaskPatchSchema,
  TaskReorderSchema,
  TaskSchema,
  TasksResponseSchema,
  TaskUpdateSchema,
} from "./today";

const ISO = "2026-05-07T14:00:00+00:00";
const UUID = "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const task = {
  id: UUID,
  title: "Llamada con equipo de diseño",
  status: "pending" as const,
  scheduled_at: ISO,
  duration_min: 45,
};

describe("TaskSchema", () => {
  it("acepta una tarea completa", () => {
    const full = { ...task, mode: "productividad" as const, priority: "alta" as const };
    expect(TaskSchema.parse(full)).toEqual(full);
  });

  it("tolera una tarea de un backend anterior sin modo ni prioridad", () => {
    expect(TaskSchema.parse(task)).toEqual(task);
  });

  it("rechaza una prioridad fuera del enum", () => {
    expect(() => TaskSchema.parse({ ...task, priority: "urgente" })).toThrow();
  });

  it("permite horario y duración nulos (tarea sin agenda)", () => {
    const parsed = TaskSchema.parse({ ...task, scheduled_at: null, duration_min: null });
    expect(parsed.scheduled_at).toBeNull();
    expect(parsed.duration_min).toBeNull();
  });

  it("rechaza título vacío", () => {
    expect(() => TaskSchema.parse({ ...task, title: "" })).toThrow();
  });

  it("rechaza estado fuera del enum", () => {
    expect(() => TaskSchema.parse({ ...task, status: "archived" })).toThrow();
  });

  it("rechaza duración no positiva", () => {
    expect(() => TaskSchema.parse({ ...task, duration_min: 0 })).toThrow();
  });
});

describe("TasksResponseSchema", () => {
  it("parsea items + total", () => {
    const parsed = TasksResponseSchema.parse({ items: [task], total: 1 });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
  });

  it("rechaza total negativo", () => {
    expect(() => TasksResponseSchema.parse({ items: [], total: -1 })).toThrow();
  });
});

describe("TaskPatchSchema", () => {
  it("acepta el toggle de estado", () => {
    expect(TaskPatchSchema.parse({ status: "done" })).toEqual({ status: "done" });
  });

  it("rechaza un body sin estado válido", () => {
    expect(() => TaskPatchSchema.parse({})).toThrow();
  });
});

describe("SuggestionSchema", () => {
  it("acepta una sugerencia con modo", () => {
    const suggestion = {
      id: UUID,
      title: "Bloque de foco 10:30–12:00",
      why: "90 min sin notificaciones para la propuesta Õmi",
      mode: "productividad" as const,
    };
    expect(SuggestionSchema.parse(suggestion)).toEqual(suggestion);
  });

  it("permite modo nulo (sugerencia transversal)", () => {
    const parsed = SuggestionSchema.parse({
      id: UUID,
      title: "Pausá 10 min · estirá",
      why: "Llevás 90 min en pantalla",
      mode: null,
    });
    expect(parsed.mode).toBeNull();
  });

  it("rechaza un porqué vacío", () => {
    expect(() => SuggestionSchema.parse({ id: UUID, title: "x", why: "", mode: null })).toThrow();
  });
});

describe("SuggestionsResponseSchema", () => {
  it("parsea la lista de sugerencias", () => {
    const parsed = SuggestionsResponseSchema.parse({
      items: [{ id: UUID, title: "Pausá 10 min", why: "Llevás 90 min en pantalla", mode: null }],
    });
    expect(parsed.items).toHaveLength(1);
  });

  it("acepta lista vacía", () => {
    expect(SuggestionsResponseSchema.parse({ items: [] }).items).toEqual([]);
  });
});

describe("RecapSchema", () => {
  it("acepta un recap pendiente (sin headline)", () => {
    const parsed = RecapSchema.parse({
      pending: true,
      date: ISO,
      headline: null,
      highlights: [],
    });
    expect(parsed.pending).toBe(true);
    expect(parsed.highlights).toEqual([]);
  });

  it("acepta un recap cerrado con highlights", () => {
    const parsed = RecapSchema.parse({
      pending: false,
      date: ISO,
      headline: "Un día de foco profundo.",
      highlights: ["Cerraste el brief de Õmi", "90 min de foco sin cortes"],
    });
    expect(parsed.headline).toContain("foco");
    expect(parsed.highlights).toHaveLength(2);
  });
});

describe("TaskCreateSchema", () => {
  it("acepta lo mínimo (solo título)", () => {
    expect(TaskCreateSchema.parse({ title: "Comprar yerba" })).toEqual({ title: "Comprar yerba" });
  });

  it("acepta horario, modo y prioridad", () => {
    const body = {
      title: "Preparar la presentación",
      scheduled_at: ISO,
      duration_min: 60,
      mode: "productividad" as const,
      priority: "alta" as const,
    };
    expect(TaskCreateSchema.parse(body)).toEqual(body);
  });

  it("rechaza el estado (lo fija el servidor) y claves de más", () => {
    expect(() => TaskCreateSchema.parse({ title: "x", status: "done" })).toThrow();
  });

  it("rechaza título vacío", () => {
    expect(() => TaskCreateSchema.parse({ title: "" })).toThrow();
  });

  it("topa el título en 200 caracteres (por code point) y la duración en 30 días", () => {
    expect(TaskCreateSchema.parse({ title: "🧉".repeat(200), duration_min: 43200 })).toBeTruthy();
    expect(() => TaskCreateSchema.parse({ title: "x".repeat(201) })).toThrow();
    expect(() => TaskCreateSchema.parse({ title: "x\0" })).toThrow();
    expect(() => TaskCreateSchema.parse({ title: "x", duration_min: 43201 })).toThrow();
    expect(() => TaskUpdateSchema.parse({ title: "x".repeat(201) })).toThrow();
  });
});

describe("TaskReorderSchema", () => {
  const other = UUID.replace(/.$/, "0");

  it("acepta los ids en orden", () => {
    expect(TaskReorderSchema.parse({ ids: [UUID, other] })).toEqual({ ids: [UUID, other] });
  });

  it("rechaza vacío, repetidos, algo que no es un id y más de 200", () => {
    for (const ids of [[], [UUID, UUID], [UUID, UUID.toUpperCase()], ["1"]]) {
      expect(TaskReorderSchema.safeParse({ ids }).success).toBe(false);
    }
    const many = Array.from({ length: 201 }, () => crypto.randomUUID());
    expect(TaskReorderSchema.safeParse({ ids: many }).success).toBe(false);
    expect(TaskReorderSchema.safeParse({ ids: many.slice(1) }).success).toBe(true);
  });
});

describe("TaskSchema: completed_at", () => {
  it("lo lee, y lo tolera nulo o ausente", () => {
    const done = { ...task, status: "done" as const, completed_at: "2026-12-29T21:10:00Z" };
    expect(TaskSchema.parse(done).completed_at).toBe("2026-12-29T21:10:00Z");
    expect(TaskSchema.parse({ ...task, completed_at: null }).completed_at).toBeNull();
    expect(TaskSchema.parse(task).completed_at).toBeUndefined();
  });
});

describe("TaskSchema: position", () => {
  it("la lee, y la tolera nula o ausente; no una fracción", () => {
    expect(TaskSchema.parse({ ...task, position: 0 }).position).toBe(0);
    expect(TaskSchema.parse({ ...task, position: null }).position).toBeNull();
    expect(TaskSchema.parse(task).position).toBeUndefined();
    expect(TaskSchema.safeParse({ ...task, position: 1.5 }).success).toBe(false);
  });
});

describe("TaskUpdateSchema", () => {
  it("acepta el toggle de siempre", () => {
    expect(TaskUpdateSchema.parse({ status: "done" })).toEqual({ status: "done" });
  });

  it("acepta un cambio parcial y limpiar horario y modo con null", () => {
    const body = { title: "Corregida", scheduled_at: null, mode: null, priority: "alta" as const };
    expect(TaskUpdateSchema.parse(body)).toEqual(body);
  });

  it("rechaza un cambio vacío", () => {
    expect(() => TaskUpdateSchema.parse({})).toThrow();
  });

  it("rechaza null en estado, título y prioridad", () => {
    expect(() => TaskUpdateSchema.parse({ status: null })).toThrow();
    expect(() => TaskUpdateSchema.parse({ title: null })).toThrow();
    expect(() => TaskUpdateSchema.parse({ priority: null })).toThrow();
  });

  it("rechaza claves de más", () => {
    expect(() => TaskUpdateSchema.parse({ duration_min: 5 })).toThrow();
  });
});
