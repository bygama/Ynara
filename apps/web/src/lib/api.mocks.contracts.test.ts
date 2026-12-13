import { configureApi } from "@ynara/core/api";
import { fetchEvents } from "@ynara/core/features/agenda";
import { fetchMemoryRef } from "@ynara/core/features/memory";
import { updatePreferences } from "@ynara/core/features/profile";
import { fetchReminders, patchReminder } from "@ynara/core/features/reminders";
import { createTask, patchTask } from "@ynara/core/features/today";
import { StreamDoneSchema } from "@ynara/shared-schemas";
import { getResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAgendaMocks } from "@/features/agenda/mocks";
import { resetMemoryMocks } from "@/features/memory/mocks";
import { resetProfileMocks } from "@/features/profile/mocks";
import { resetTodayMocks } from "@/features/today/mocks";
import { handlers } from "./api.mocks";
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

  it("from sin to es un 422", async () => {
    const response = await getResponse(
      handlers,
      new Request(url("/v1/events?from=2026-12-14T00%3A00%3A00%2B00%3A00")),
    );
    expect(response?.status).toBe(422);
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

  it("un a11y con todo en null no toca nada", async () => {
    const user = await updatePreferences({ a11y: { motion: null, text_size: null } });
    expect(user.preferences.a11y).toEqual({
      text_size: "md",
      high_contrast: false,
      motion: "auto",
    });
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
