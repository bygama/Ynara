import { describe, expect, it } from "vitest";

import {
  AgendaEventSchema,
  EventCreateSchema,
  EventPatchSchema,
  EventsResponseSchema,
  OccurrenceMovedSchema,
  OccurrenceMoveSchema,
} from "./agenda";

const ISO = "2026-05-07T14:00:00+00:00";
const UUID = "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const event = {
  id: UUID,
  title: "Reunión con cátedra",
  start_at: ISO,
  duration_min: 45,
  mode: "productividad" as const,
  status: "confirmed" as const,
  location: "Aula 3",
};

describe("AgendaEventSchema", () => {
  it("acepta un evento completo", () => {
    expect(AgendaEventSchema.parse(event)).toEqual(event);
  });

  it("conserva el origen del evento (ADR-041) y lo acepta ausente", () => {
    expect(AgendaEventSchema.parse({ ...event, source: "google" }).source).toBe("google");
    expect(AgendaEventSchema.parse(event).source).toBeUndefined();
    expect(() => AgendaEventSchema.parse({ ...event, source: "outlook" })).toThrow();
  });

  it("permite modo y location nulos (evento transversal sin lugar)", () => {
    const parsed = AgendaEventSchema.parse({ ...event, mode: null, location: null });
    expect(parsed.mode).toBeNull();
    expect(parsed.location).toBeNull();
  });

  it("rechaza título vacío", () => {
    expect(() => AgendaEventSchema.parse({ ...event, title: "" })).toThrow();
  });

  it("rechaza duración no positiva", () => {
    expect(() => AgendaEventSchema.parse({ ...event, duration_min: 0 })).toThrow();
  });

  it("rechaza estado fuera del enum", () => {
    expect(() => AgendaEventSchema.parse({ ...event, status: "archived" })).toThrow();
  });

  it("rechaza start_at sin offset", () => {
    expect(() => AgendaEventSchema.parse({ ...event, start_at: "2026-05-07T14:00:00" })).toThrow();
  });

  it("acepta los campos de calendario v2 (time_zone, all_day, recurrence)", () => {
    const parsed = AgendaEventSchema.parse({
      ...event,
      time_zone: "America/Argentina/Buenos_Aires",
      all_day: false,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
    });
    expect(parsed.time_zone).toBe("America/Argentina/Buenos_Aires");
    expect(parsed.all_day).toBe(false);
    expect(parsed.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
  });

  it("los campos v2 son opcionales (back-compat con el mock)", () => {
    const parsed = AgendaEventSchema.parse(event);
    expect(parsed).not.toHaveProperty("recurrence");
    expect(parsed.time_zone).toBeUndefined();
  });

  it("acepta recurrence null (evento único explícito)", () => {
    expect(AgendaEventSchema.parse({ ...event, recurrence: null }).recurrence).toBeNull();
  });

  it("rechaza recurrence que no sea array de strings", () => {
    expect(() => AgendaEventSchema.parse({ ...event, recurrence: "RRULE:FREQ=DAILY" })).toThrow();
  });

  it("rechaza all_day no booleano", () => {
    expect(() => AgendaEventSchema.parse({ ...event, all_day: "si" })).toThrow();
  });

  it("rechaza recurrence sin time_zone (invariante DST del ADR-023)", () => {
    expect(() => AgendaEventSchema.parse({ ...event, recurrence: ["RRULE:FREQ=DAILY"] })).toThrow();
  });

  it("acepta recurrence cuando trae time_zone", () => {
    const parsed = AgendaEventSchema.parse({
      ...event,
      time_zone: "America/Argentina/Buenos_Aires",
      recurrence: ["RRULE:FREQ=DAILY"],
    });
    expect(parsed.recurrence).toHaveLength(1);
  });
});

describe("EventsResponseSchema", () => {
  it("parsea items + total", () => {
    const parsed = EventsResponseSchema.parse({ items: [event], total: 1 });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
  });

  it("acepta lista vacía", () => {
    expect(EventsResponseSchema.parse({ items: [], total: 0 }).items).toEqual([]);
  });

  it("rechaza total negativo", () => {
    expect(() => EventsResponseSchema.parse({ items: [], total: -1 })).toThrow();
  });
});

describe("EventCreateSchema", () => {
  it("acepta el form mínimo (título + inicio + duración)", () => {
    const parsed = EventCreateSchema.parse({
      title: "Estudiar cap. 3",
      start_at: ISO,
      duration_min: 90,
    });
    expect(parsed.title).toBe("Estudiar cap. 3");
    expect(parsed.mode).toBeUndefined();
  });

  it("acepta mode y location opcionales", () => {
    const parsed = EventCreateSchema.parse({
      title: "x",
      start_at: ISO,
      duration_min: 30,
      mode: "estudio",
      location: "Biblioteca",
    });
    expect(parsed.mode).toBe("estudio");
  });

  it("rechaza un create sin título", () => {
    expect(() => EventCreateSchema.parse({ start_at: ISO, duration_min: 30 })).toThrow();
  });

  it("acepta los campos de calendario v2 (time_zone, recurrence)", () => {
    const parsed = EventCreateSchema.parse({
      title: "Clase semanal",
      start_at: ISO,
      duration_min: 60,
      time_zone: "America/Argentina/Buenos_Aires",
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=10"],
    });
    expect(parsed.recurrence).toHaveLength(1);
    expect(parsed.time_zone).toBe("America/Argentina/Buenos_Aires");
  });
});

describe("EventPatchSchema", () => {
  it("acepta un patch parcial", () => {
    expect(EventPatchSchema.parse({ status: "cancelled" })).toEqual({ status: "cancelled" });
  });

  it("acepta un patch vacío (no-op)", () => {
    expect(EventPatchSchema.parse({})).toEqual({});
  });

  it("rechaza un campo con valor inválido", () => {
    expect(() => EventPatchSchema.parse({ duration_min: -5 })).toThrow();
  });
});

describe("notas y enlace de la reunión", () => {
  const extras = { notes: "Llevar el TP impreso", meeting_url: "https://meet.example.com/abc" };

  it("viajan al crear, al editar (null limpia) y al leer", () => {
    const create = { title: "Clase", start_at: ISO, duration_min: 60, ...extras };
    expect(EventCreateSchema.parse(create)).toMatchObject(extras);
    expect(EventPatchSchema.parse(extras)).toEqual(extras);
    expect(EventPatchSchema.parse({ notes: null, meeting_url: null })).toEqual({
      notes: null,
      meeting_url: null,
    });
    expect(AgendaEventSchema.parse({ ...event, ...extras })).toMatchObject(extras);
  });

  it("saca los espacios de los bordes del enlace", () => {
    expect(EventPatchSchema.parse({ meeting_url: " http://meet.example.com " }).meeting_url).toBe(
      "http://meet.example.com",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,hola",
    "ftp://example.com",
    "//example.com",
    "example.com/abc",
    "https://",
    "https:///abc",
    "https://a b.com",
    "https:\\\\example.com",
    "",
    `https://example.com/${"a".repeat(2048)}`,
    "https://ana:clave@example.com",
    "https://banco.com@example.com/abc",
    "https://example.com:0",
    "https://example.com:65536",
    "https://example.com:abc",
  ])("rechaza el enlace %s", (meeting_url) => {
    expect(EventPatchSchema.safeParse({ meeting_url }).success).toBe(false);
  });

  it.each([
    "https://example.com:8443/a@b?hora=10:30",
    "https://[::1]:3000/x",
    "https://[::1]/x",
    "https://example.com:",
  ])("acepta el enlace %s", (meeting_url) => {
    expect(EventPatchSchema.safeParse({ meeting_url }).success).toBe(true);
  });

  it("topa las notas en 4000 caracteres, por code point", () => {
    expect(EventPatchSchema.safeParse({ notes: "\u{1F4DA}".repeat(4000) }).success).toBe(true);
    expect(EventPatchSchema.safeParse({ notes: "a".repeat(4001) }).success).toBe(false);
  });
});

describe("lo que entra de un evento, como en Pydantic", () => {
  const base = { title: "Clase", start_at: ISO, duration_min: 60, time_zone: "UTC" };
  const accepts = (fields: object) => [
    EventCreateSchema.safeParse({ ...base, ...fields }).success,
    EventPatchSchema.safeParse(fields).success,
  ];

  it.each(["title", "location", "time_zone", "notes"])("%s no admite el carácter nulo", (field) => {
    expect(accepts({ [field]: "a\0" })).toEqual([false, false]);
  });

  it("topa las líneas de la serie, su largo y el total", () => {
    const skipped = "EXDATE;TZID=America/Argentina/Buenos_Aires:20261230T120000";
    expect(accepts({ recurrence: Array(400).fill(skipped) })).toEqual([true, true]);
    expect(accepts({ recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2"] })).toEqual([
      true,
      true,
    ]);
    for (const recurrence of [
      Array(401).fill("RRULE:FREQ=DAILY"),
      ["X".repeat(501)],
      Array(51).fill("X".repeat(500)),
      ["RRULE:FREQ=DAILY\0"],
    ]) {
      expect(accepts({ recurrence })).toEqual([false, false]);
    }
  });
});

describe("mover una sola fecha de una serie", () => {
  const move = { occurrence_start: ISO, start_at: "2026-05-08T10:00:00-03:00" };

  it("las dos fechas llevan huso y la duración es opcional", () => {
    expect(OccurrenceMoveSchema.parse(move)).toEqual(move);
    for (const duration_min of [30, null]) {
      expect(OccurrenceMoveSchema.safeParse({ ...move, duration_min }).success).toBe(true);
    }
    for (const bad of [
      { start_at: "2026-05-08T10:00:00" },
      { occurrence_start: "2026-05-07T14:00:00" },
      { occurrence_start: undefined },
      { duration_min: 0 },
      { duration_min: 1.5 },
    ]) {
      expect(OccurrenceMoveSchema.safeParse({ ...move, ...bad }).success).toBe(false);
    }
  });

  it("vuelven la serie y el evento suelto", () => {
    const series = { ...event, recurrence: ["RRULE:FREQ=WEEKLY"], time_zone: "UTC" };
    const moved = { series, event: { ...event, recurrence: null } };
    expect(OccurrenceMovedSchema.parse(moved)).toEqual(moved);
    expect(OccurrenceMovedSchema.safeParse({ series }).success).toBe(false);
  });
});
