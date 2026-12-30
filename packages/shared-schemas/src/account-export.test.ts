import { describe, expect, it } from "vitest";

import {
  AccountExportSchema,
  ReminderCreateSchema,
  ReminderPatchSchema,
  ReminderPostponeSchema,
  RemindersResponseSchema,
} from "./account-export";

// Datos sintéticos: ningún dato real de una persona.
const ISO = "2026-05-08T09:42:00+00:00";
const UUID = "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function validExport() {
  return {
    version: 1,
    exported_at: ISO,
    profile: {
      id: UUID,
      email: "persona@example.com",
      display_name: "Persona",
      is_ephemeral: false,
      onboarding_completed: true,
      time_zone: "America/Argentina/Buenos_Aires",
      retention_sensitive_days: 180,
      preferences: { interested_modes: ["estudio"] },
      created_at: ISO,
      updated_at: ISO,
    },
    memory: { version: 1, exported_at: ISO, semantic: [], episodic: [], procedural: [] },
    sessions: [{ id: UUID, mode: "estudio", started_at: ISO, ended_at: null }],
    turns: [{ id: UUID, session_id: UUID, role: "user", content: "Hola", seq: 0, created_at: ISO }],
    events: [
      {
        id: UUID,
        title: "Clase",
        start_at: ISO,
        duration_min: 60,
        mode: "estudio",
        status: "confirmed",
        location: null,
        time_zone: null,
        all_day: false,
        recurrence: null,
      },
    ],
    tasks: [{ id: UUID, title: "Leer", status: "pending", scheduled_at: null, duration_min: null }],
    reminders: [{ id: UUID, text: "Llamar", remind_at: ISO, status: "pending" }],
    devices: [{ id: UUID, platform: "web", last_seen_at: ISO }],
  };
}

describe("AccountExportSchema", () => {
  it("acepta un export v1 completo", () => {
    expect(AccountExportSchema.safeParse(validExport()).success).toBe(true);
  });

  it("acepta un perfil sin email y con preferences libres (UserOut de Pydantic)", () => {
    const data = validExport();
    const parsed = AccountExportSchema.safeParse({
      ...data,
      profile: { ...data.profile, email: null, preferences: { algo_nuevo: true } },
    });
    expect(parsed.success).toBe(true);
  });

  it("acepta el estado de Google Calendar sin token, o null (ADR-041)", () => {
    const data = validExport();
    const link = {
      status: "connected",
      last_synced_at: null,
      connected_at: "2026-12-14T12:00:00Z",
    };
    expect(AccountExportSchema.safeParse({ ...data, google_calendar: link }).success).toBe(true);
    expect(AccountExportSchema.safeParse({ ...data, google_calendar: null }).success).toBe(true);
    expect(
      AccountExportSchema.safeParse({ ...data, google_calendar: { ...link, status: "otro" } })
        .success,
    ).toBe(false);
  });

  it("rechaza algo que no es un export (falta un bloque)", () => {
    const { devices: _devices, ...withoutDevices } = validExport();
    expect(AccountExportSchema.safeParse(withoutDevices).success).toBe(false);
  });

  it("cuenta el largo de un recordatorio por code point, como el backend", () => {
    const withReminder = (text: string) => ({
      ...validExport(),
      reminders: [{ id: UUID, text, remind_at: ISO, status: "pending" }],
    });
    // 1000 emojis son 1000 caracteres para Pydantic y 2000 unidades UTF-16.
    expect(AccountExportSchema.safeParse(withReminder("😀".repeat(1000))).success).toBe(true);
    expect(AccountExportSchema.safeParse(withReminder("😀".repeat(1001))).success).toBe(false);
  });

  it("rechaza una versión de formato desconocida", () => {
    expect(AccountExportSchema.safeParse({ ...validExport(), version: 2 }).success).toBe(false);
  });

  it("rechaza un bloque con la forma equivocada", () => {
    expect(AccountExportSchema.safeParse({ ...validExport(), turns: {} }).success).toBe(false);
    const data = validExport();
    expect(
      AccountExportSchema.safeParse({
        ...data,
        devices: [{ id: UUID, platform: "smart-tv", last_seen_at: ISO }],
      }).success,
    ).toBe(false);
  });

  it("rechaza un body que no es JSON de export (p. ej. texto de error)", () => {
    expect(AccountExportSchema.safeParse("Internal Server Error").success).toBe(false);
    expect(AccountExportSchema.safeParse(null).success).toBe(false);
  });
});

describe("recordatorios cerrados (done)", () => {
  it("el export acepta un recordatorio done y una tarea con modo y prioridad", () => {
    const data = validExport();
    const parsed = AccountExportSchema.parse({
      ...data,
      tasks: [{ ...data.tasks[0], mode: "estudio", priority: "alta" }],
      reminders: [{ ...data.reminders[0], status: "done" }],
    });
    expect(parsed.reminders[0]?.status).toBe("done");
    expect(parsed.tasks[0]?.priority).toBe("alta");
  });

  it("ReminderCreateSchema: texto y hora con huso, y la regla si se repite", () => {
    const body = { text: "Llamar", remind_at: ISO };
    expect(ReminderCreateSchema.parse(body)).toEqual(body);
    for (const recurrence of ["RRULE:FREQ=DAILY", null]) {
      expect(ReminderCreateSchema.parse({ ...body, recurrence })).toEqual({ ...body, recurrence });
    }
    expect(ReminderCreateSchema.safeParse({ ...body, text: "😀".repeat(1000) }).success).toBe(true);
    for (const bad of [
      { remind_at: ISO },
      { text: "Llamar" },
      { ...body, text: "" },
      { ...body, text: "😀".repeat(1001) },
      { ...body, text: "a\0" },
      { ...body, remind_at: "2026-12-14T11:00:00" },
      { ...body, recurrence: "" },
      { ...body, recurrence: "R".repeat(201) },
      { ...body, status: "done" },
    ]) {
      expect(ReminderCreateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("ReminderPatchSchema acepta cerrar y deshacer, no sent", () => {
    expect(ReminderPatchSchema.parse({ status: "done" })).toEqual({ status: "done" });
    expect(ReminderPatchSchema.parse({ status: "pending" })).toEqual({ status: "pending" });
    expect(() => ReminderPatchSchema.parse({ status: "sent" })).toThrow();
    expect(() => ReminderPatchSchema.parse({ status: "done", user_id: "x" })).toThrow();
  });

  it("ReminderPostponeSchema: la hora nueva y la que se ve, con huso", () => {
    const body = { remind_at: ISO, occurrence_at: ISO };
    expect(ReminderPostponeSchema.parse(body)).toEqual(body);
    expect(() => ReminderPostponeSchema.parse({ remind_at: ISO })).toThrow();
    const naive = { ...body, remind_at: "2026-12-14T11:00:00" };
    expect(() => ReminderPostponeSchema.parse(naive)).toThrow();
    expect(() => ReminderPostponeSchema.parse({ ...body, status: "done" })).toThrow();
  });

  it("RemindersResponseSchema: la página y el total entero, como el Pydantic", () => {
    const reminder = { id: UUID, text: "Llamar", remind_at: ISO, status: "pending" };
    expect(RemindersResponseSchema.parse({ items: [reminder], total: 3 })).toEqual({
      items: [reminder],
      total: 3,
    });
    expect(() => RemindersResponseSchema.parse({ items: [reminder], total: 1.5 })).toThrow();
    expect(() => RemindersResponseSchema.parse({ items: [reminder] })).toThrow();
    expect(() =>
      RemindersResponseSchema.parse({ items: [{ ...reminder, status: "x" }], total: 1 }),
    ).toThrow();
  });
});
