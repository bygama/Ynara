import { api, configureApi } from "@ynara/core/api";
import {
  fetchEventById,
  fetchEvents,
  isOccurrenceNotFoundError,
  moveOccurrence,
} from "@ynara/core/features/agenda";
import {
  changePassword,
  requestPasswordChallenge,
  revokeOtherSessions,
  setPassword,
} from "@ynara/core/features/auth";
import { fetchMemoryRef } from "@ynara/core/features/memory";
import { updatePreferences } from "@ynara/core/features/profile";
import { createReminder, fetchReminders, patchReminder } from "@ynara/core/features/reminders";
import { createTask, patchTask, reorderTasks } from "@ynara/core/features/today";
import {
  AgendaEventSchema,
  OnboardingOutSchema,
  StreamDoneSchema,
  TasksResponseSchema,
} from "@ynara/shared-schemas";
import { getResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { importGoogleEventsMock, resetAgendaMocks } from "@/features/agenda/mocks";
import { resetMemoryMocks } from "@/features/memory/mocks";
import { getCurrentUser, resetProfileMocks, setMockSignInMethods } from "@/features/profile/mocks";
import { resetTodayMocks } from "@/features/today/mocks";
import { handlers, WRONG_CURRENT_PASSWORD } from "./api.mocks";
import { env } from "./env";

/**
 * Los contratos nuevos del backend (PR 2) contra los datos de mentira, con los
 * hooks de verdad de `@ynara/core`: si un mock devuelve algo que el cliente no
 * acepta, la web con mocks no anda.
 */
const url = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

beforeEach(() => {
  // Cada test arranca con los datos de mentira de fábrica: no dependen del orden.
  resetTodayMocks();
  resetAgendaMocks();
  resetProfileMocks();
  resetMemoryMocks();
  configureApi({
    baseUrl: env.NEXT_PUBLIC_API_URL,
    getToken: () => null,
    fetchImpl: async (input, init) => {
      const response = await getResponse(handlers, new Request(input, init));
      if (!response) throw new Error(`No hay mock para ${input}`);
      return response;
    },
  });
});

describe("pendientes", () => {
  it("sumar uno lo crea pending y normal, y el cambio parcial lo corrige", async () => {
    const task = await createTask({ title: "Comprar el regalo de Sofi", mode: "vida" });
    expect(task).toMatchObject({ status: "pending", priority: "normal", mode: "vida" });

    const moved = await patchTask(task.id, {
      title: "Comprar el regalo de Sofi (libro)",
      priority: "alta",
      mode: null,
    });
    expect(moved).toMatchObject({
      title: "Comprar el regalo de Sofi (libro)",
      priority: "alta",
      mode: null,
      status: "pending",
    });
  });

  it("el toggle de siempre ({ status }) sigue andando", async () => {
    const task = await createTask({ title: "Llamar a Juli" });
    expect((await patchTask(task.id, { status: "done" })).status).toBe("done");
  });
});

describe("recordatorios", () => {
  it("paginan con limit y offset como el backend, y fetchReminders los trae todos", async () => {
    const get = async (query: string) =>
      getResponse(handlers, new Request(url(`/v1/reminders${query}`)));
    const all = await (await get(""))?.json();
    expect(all.total).toBeGreaterThan(1);
    const page = await (await get("?limit=1&offset=1"))?.json();
    expect(page.items).toHaveLength(1);
    expect(page.items[0].id).toBe(all.items[1].id);
    expect(page.total).toBe(all.total);
    expect((await get("?limit=201"))?.status).toBe(422);
    expect((await get("?offset=-1"))?.status).toBe(422);

    expect((await fetchReminders()).map((r) => r.id)).toEqual(
      all.items.map((r: { id: string }) => r.id),
    );
  });

  it("crear uno a mano lo deja pendiente y en la lista", async () => {
    const body = { text: "Llamar a Sofi", remind_at: "2027-01-04T10:00:00-03:00" };
    const once = await createReminder(body);
    expect(once).toMatchObject({ ...body, status: "pending", recurrence: null });
    const daily = await createReminder({ ...body, recurrence: "RRULE:FREQ=DAILY" });
    expect(daily.recurrence).toBe("RRULE:FREQ=DAILY");
    const ids = (await fetchReminders()).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([once.id, daily.id]));
  });

  it("cerrar y deshacer; sent da 422 como el backend", async () => {
    const list = await (await getResponse(handlers, new Request(url("/v1/reminders"))))?.json();
    // Uno que todavía no sonó: deshacerlo vuelve a `pending`.
    const id: string = list.items.find(
      (r: { status: string; remind_at: string }) =>
        r.status === "pending" && Date.parse(r.remind_at) > Date.now(),
    ).id;
    expect((await patchReminder(id, { status: "done" })).status).toBe("done");
    expect((await patchReminder(id, { status: "pending" })).status).toBe("pending");

    const sent = await getResponse(
      handlers,
      new Request(url(`/v1/reminders/${id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "sent" }),
      }),
    );
    expect(sent?.status).toBe(422);
  });

  it("deshacer un hecho cuya hora ya pasó lo deja en sent (no se vuelve a despachar)", async () => {
    const list = await (await getResponse(handlers, new Request(url("/v1/reminders"))))?.json();
    const overdue = list.items.find(
      (r: { status: string; remind_at: string }) =>
        r.status === "done" && Date.parse(r.remind_at) <= Date.now(),
    );
    expect(overdue).toBeDefined();
    expect((await patchReminder(overdue.id, { status: "pending" })).status).toBe("sent");
  });
});

describe("agenda por rango", () => {
  it("devuelve solo lo que se cruza con el rango (el + del huso llega bien)", async () => {
    const all = await fetchEvents();
    const first = all[0];
    expect(first).toBeDefined();
    const start = new Date(Date.parse(first?.start_at ?? "") - 60_000);
    const end = new Date(Date.parse(first?.start_at ?? "") + 60_000);
    // Un huso con `+`: si viajara sin escapar, el mock lo leería mal.
    const iso = (d: Date) => d.toISOString().replace("Z", "+00:00");
    const items = await fetchEvents({ from: iso(start), to: iso(end) });
    expect(items.map((e) => e.id)).toContain(first?.id);
    // Lo que no se cruza con la ventana (y no es una serie) no viene.
    const outside = all.filter(
      (e) =>
        !e.recurrence?.length &&
        (Date.parse(e.start_at) >= end.getTime() ||
          Date.parse(e.start_at) + e.duration_min * 60_000 <= start.getTime()),
    );
    expect(outside.length).toBeGreaterThan(0);
    for (const e of outside) expect(items.map((i) => i.id)).not.toContain(e.id);
  });

  it("sin huso o con el rango al revés es un 422", async () => {
    for (const query of [
      "from=2026-12-14T00%3A00%3A00&to=2026-12-21T00%3A00%3A00%2B00%3A00",
      "from=2026-12-21T00%3A00%3A00Z&to=2026-12-14T00%3A00%3A00Z",
    ]) {
      const response = await getResponse(handlers, new Request(url(`/v1/events?${query}`)));
      expect(response?.status).toBe(422);
    }
  });

  it("uno por id trae el mismo evento; uno que no está, null", async () => {
    const [first] = await fetchEvents();
    expect(first).toBeDefined();
    expect(await fetchEventById(first?.id ?? "")).toEqual(first);
    expect(await fetchEventById("00000000-0000-4000-8000-000000000999")).toBeNull();
  });

  it("from sin to es un 422", async () => {
    const response = await getResponse(
      handlers,
      new Request(url("/v1/events?from=2026-12-14T00%3A00%3A00%2B00%3A00")),
    );
    expect(response?.status).toBe(422);
  });
});

describe("pendientes: cuándo se completan y su orden", () => {
  const list = async () => TasksResponseSchema.parse(await api.get<unknown>("/v1/tasks")).items;

  it("se fecha al completar, repetirlo no mueve la fecha y destildar la limpia", async () => {
    const task = (await list()).find((t) => t.status === "pending");
    const id = task?.id ?? "";
    const done = await patchTask(id, { status: "done" });
    expect(done.completed_at).toEqual(expect.any(String));
    expect((await patchTask(id, { status: "done" })).completed_at).toBe(done.completed_at);
    expect((await patchTask(id, { status: "pending" })).completed_at).toBeNull();
  });

  it("el orden a mano queda; con una que no está es un 404 y no cambia nada", async () => {
    const pending = async () => (await list()).filter((t) => t.status === "pending");
    const ids = (await pending()).map((t) => t.id);
    const reversed = [...ids].reverse();
    await reorderTasks(reversed);
    expect((await pending()).map((t) => t.id)).toEqual(reversed);
    expect((await pending()).map((t) => t.position)).toEqual(ids.map((_id, i) => i));
    await expect(
      reorderTasks([...ids, "00000000-0000-4000-8000-000000000999"]),
    ).rejects.toMatchObject({ status: 404 });
    expect((await pending()).map((t) => t.id)).toEqual(reversed);
  });
});

describe("la página de pendientes", () => {
  it("respeta el tope que se pide, y uno pasado de 200 es un 422", async () => {
    const one = TasksResponseSchema.parse(await api.get<unknown>("/v1/tasks?limit=1"));
    expect(one.items).toHaveLength(1);
    expect(one.total).toBeGreaterThan(1);
    await expect(api.get("/v1/tasks?limit=201")).rejects.toMatchObject({ status: 422 });
  });
});

describe("orden de las hechas", () => {
  it("van después de los pendientes, la última completada primero", async () => {
    const list = async () => TasksResponseSchema.parse(await api.get<unknown>("/v1/tasks")).items;
    const [first, ...rest] = await list();
    expect(first?.status).toBe("pending");
    const old = rest.find((t) => t.status === "done");
    // La de ejemplo se completó hoy a las 9:40: la fecha de la nueva no depende del reloj.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(old?.completed_at ?? "") + 60_000 });
    try {
      await patchTask(first?.id ?? "", { status: "done" });
    } finally {
      vi.useRealTimers();
    }
    const items = await list();
    expect(items.map((t) => t.status)).toEqual(["pending", "done", "done"]);
    expect(items.slice(1).map((t) => t.id)).toEqual([first?.id, old?.id]);
  });
});

describe("lo que se guarda al contar de sí", () => {
  const send = async (extra: Record<string, unknown> = {}) => {
    const raw = await api.post<unknown>("/v1/onboarding", {
      display_name: "Ana",
      interested_modes: ["estudio"],
      a11y: { text_size: "md", high_contrast: false, motion: "auto" },
      ...extra,
    });
    const { facts_saved, facts_failed, facts_skipped } = OnboardingOutSchema.parse(raw);
    return [facts_saved, facts_failed, facts_skipped];
  };
  const about = {
    dedication: "estudio",
    study_what: "Física",
    work_what: "",
    purpose: "organizarme",
    interests: "",
  };

  it("cuenta los hechos y la dedicación; la segunda vez dice que ya estaba", async () => {
    expect(await send()).toEqual([0, 0, null]);
    expect(await send({ mood: ["tranqui"], about })).toEqual([4, 0, null]);
    expect(await send({ mood: ["tranqui"], about })).toEqual([0, 0, "already_saved"]);
  });

  it("en pausa no guarda nada, la pausa sigue y sin ella se puede reenviar", async () => {
    await updatePreferences({ memory_paused: true });
    expect(await send({ about })).toEqual([0, 0, "paused"]);
    expect(getCurrentUser().preferences.memory_paused).toBe(true);
    await updatePreferences({ memory_paused: false });
    expect(await send({ about })).toEqual([3, 0, null]);
  });
});

describe("notas y enlace de un evento", () => {
  it("se guardan al crear y se limpian con null; un enlace que no es http(s) es un 422", async () => {
    const extras = { notes: "Llevar el TP", meeting_url: "https://meet.example.com/abc" };
    const created = AgendaEventSchema.parse(
      await api.post<unknown>("/v1/events", {
        title: "Consulta",
        start_at: "2026-12-30T15:00:00Z",
        duration_min: 30,
        ...extras,
      }),
    );
    expect(created).toMatchObject(extras);
    const cleared = await api.patch<unknown>(`/v1/events/${created.id}`, { meeting_url: null });
    expect(cleared).toMatchObject({ notes: extras.notes, meeting_url: null });
    await expect(
      api.patch(`/v1/events/${created.id}`, { meeting_url: "javascript:alert(1)" }),
    ).rejects.toMatchObject({ status: 422 });
  });
});

describe("mover una sola fecha de una serie", () => {
  const start_at = "2026-12-02T19:00:00Z";
  const move = {
    occurrence_start: "2026-12-16T16:00:00-03:00",
    start_at: "2026-12-17T10:00:00-03:00",
  };
  const create = async (fields: object) =>
    AgendaEventSchema.parse(
      await api.post<unknown>("/v1/events", {
        title: "Inglés",
        start_at,
        duration_min: 60,
        time_zone: "America/Argentina/Buenos_Aires",
        recurrence: ["RRULE:FREQ=WEEKLY"],
        location: "Aula 2",
        ...fields,
      }),
    );

  it("la serie saltea esa fecha y queda un evento suelto con sus datos", async () => {
    const { id } = await create({});
    const { series, event } = await moveOccurrence(id, { ...move, duration_min: 30 });
    expect(series).toMatchObject({
      id,
      start_at,
      recurrence: ["RRULE:FREQ=WEEKLY", "EXDATE:20261216T190000Z"],
    });
    expect(event).toMatchObject({
      title: "Inglés",
      location: "Aula 2",
      start_at: move.start_at,
      duration_min: 30,
      recurrence: null,
    });
    expect(event.id).not.toBe(id);
    expect(await fetchEventById(event.id)).toEqual(event);
    // Otra vez la misma: ya no está.
    await expect(moveOccurrence(id, move)).rejects.toSatisfy(isOccurrenceNotFoundError);
  });

  it("de día completo se saltea por día", async () => {
    const { id } = await create({
      start_at: "2026-12-02T03:00:00Z",
      duration_min: 1440,
      all_day: true,
    });
    const { series } = await moveOccurrence(id, {
      ...move,
      occurrence_start: "2026-12-16T03:00:00Z",
    });
    expect(series.recurrence).toEqual(["RRULE:FREQ=WEEKLY", "EXDATE;VALUE=DATE:20261216"]);
  });

  it("rechaza lo que no es de la serie, lo que no existe y lo de Google", async () => {
    const { id } = await create({});
    const other = { ...move, occurrence_start: "2026-12-16T16:30:00-03:00" };
    await expect(moveOccurrence(id, other)).rejects.toSatisfy(isOccurrenceNotFoundError);
    const single = await create({ recurrence: null });
    await expect(
      moveOccurrence(single.id, { ...move, occurrence_start: start_at }),
    ).rejects.toSatisfy(isOccurrenceNotFoundError);
    await expect(moveOccurrence(crypto.randomUUID(), move)).rejects.toMatchObject({ status: 404 });
    await expect(
      moveOccurrence(id, { ...move, start_at: "2026-12-17T10:00:00" }),
    ).rejects.toMatchObject({ status: 422 });
    importGoogleEventsMock();
    const google = (await fetchEvents()).find((e) => e.source === "google");
    await expect(moveOccurrence(google?.id ?? "", move)).rejects.toMatchObject({
      status: 409,
      body: { detail: { code: "event_read_only" } },
    });
  });
});

describe("ajustes de Vos", () => {
  it("se mergean: a11y campo por campo y los modos de interés no se pisan", async () => {
    const user = await updatePreferences({
      voice_speed: 1.2,
      memory_paused: true,
      theme: null,
      a11y: { motion: "reduce" },
    });
    expect(user.preferences).toMatchObject({
      voice_speed: 1.2,
      memory_paused: true,
      interested_modes: ["productividad", "estudio"],
      a11y: { text_size: "md", high_contrast: false, motion: "reduce" },
    });
    expect(user.preferences.theme).toBeUndefined();
  });

  it("guardan cuándo avisar", async () => {
    const user = await updatePreferences({
      notify_events_lead_min: 30,
      notify_daily_time: "07:15",
    });
    expect(user.preferences).toMatchObject({
      notify_events_lead_min: 30,
      notify_daily_time: "07:15",
    });
  });

  it("un a11y con todo en null no toca nada", async () => {
    const user = await updatePreferences({ a11y: { motion: null, text_size: null } });
    expect(user.preferences.a11y).toEqual({
      text_size: "md",
      high_contrast: false,
      motion: "auto",
    });
  });
});

describe("contraseña y sesiones", () => {
  const newPassword = "nueva-clave-77";

  it("cambiarla devuelve tokens; la actual mal, 403; una floja, 422 con su campo", async () => {
    const tokens = await changePassword({ currentPassword: "vieja-clave-11", newPassword });
    expect(tokens.refresh_token).toMatch(/^mock-refresh-/);
    await expect(
      changePassword({ currentPassword: WRONG_CURRENT_PASSWORD, newPassword }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      changePassword({ currentPassword: "vieja-clave-11", newPassword: "corta-1" }),
    ).rejects.toMatchObject({
      status: 422,
      body: { detail: [{ loc: ["body", "new_password"] }] },
    });
  });

  it("una cuenta de Google crea la suya una vez, y después entra de las dos formas", async () => {
    // La de demo ya tiene contraseña: no hay nada que crear.
    await expect(requestPasswordChallenge()).rejects.toMatchObject({ status: 403 });

    setMockSignInMethods({ password: false, google: true });
    await expect(
      changePassword({ currentPassword: "vieja-clave-11", newPassword }),
    ).rejects.toMatchObject({ status: 403 });
    expect((await requestPasswordChallenge()).nonce).not.toBe("");
    await setPassword({ googleCredential: "id-token", newPassword });

    expect(getCurrentUser()).toMatchObject({ has_password: true, has_google: true });
    await expect(setPassword({ googleCredential: "id-token", newPassword })).rejects.toMatchObject({
      status: 403,
    });
  });

  it("cerrar las otras sesiones devuelve los tokens de esta", async () => {
    expect((await revokeOtherSessions("mock-refresh-1")).access_token).toMatch(/^mock-token-/);
    await expect(revokeOtherSessions("")).rejects.toMatchObject({ status: 422 });
  });
});

describe("recuerdos del turno", () => {
  it("el done del stream trae memory_refs y cada uno se pide por su referencia", async () => {
    const response = await getResponse(
      handlers,
      new Request(url("/v1/chat/stream"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "¿qué sabés de mí?", mode: "vida" }),
      }),
    );
    const text = (await response?.text()) ?? "";
    const raw = /event: done\ndata: (.+)\n/.exec(text)?.[1] ?? "{}";
    const done = StreamDoneSchema.parse(JSON.parse(raw));
    expect(done.memory_refs.length).toBeGreaterThan(0);

    for (const ref of done.memory_refs) {
      expect((await fetchMemoryRef(ref.layer, ref.ref)).status).toBe("found");
    }
    expect(await fetchMemoryRef("semantic", "00000000-0000-4000-8000-000000000999")).toEqual({
      status: "gone",
    });
  });
});
