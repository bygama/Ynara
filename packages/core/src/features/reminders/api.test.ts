import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const patch = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../../api", () => ({ api: { get, patch, post, delete: del } }));

const {
  REMINDERS_PAGE_LIMIT,
  createReminder,
  deleteReminder,
  fetchReminders,
  patchReminder,
  postponeReminder,
  remindersPath,
} = await import("./api");

const ID = "00000000-0000-4000-8000-0000000000b1";
const OUT = {
  id: ID,
  text: "Llamar a Sofi",
  remind_at: "2026-12-14T10:00:00-03:00",
  status: "done",
};

beforeEach(() => {
  get.mockReset();
  patch.mockReset();
  post.mockReset();
  del.mockReset();
});

/** `n` recordatorios sintéticos, con ids válidos. */
const many = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    ...OUT,
    id: `00000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`,
    status: "pending",
  }));

describe("fetchReminders", () => {
  it("si entran todos, un solo pedido con el tope del backend", async () => {
    get.mockResolvedValue({ items: many(3), total: 3 });
    const items = await fetchReminders();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("/v1/reminders?limit=200&offset=0");
    expect(items).toHaveLength(3);
  });

  it("si no entran, pide la última ventana (los de hoy y los que vienen)", async () => {
    get
      .mockResolvedValueOnce({ items: many(REMINDERS_PAGE_LIMIT), total: 250 })
      .mockResolvedValueOnce({ items: many(REMINDERS_PAGE_LIMIT, 50), total: 250 });
    const items = await fetchReminders();
    expect(get).toHaveBeenNthCalledWith(2, remindersPath(50));
    expect(remindersPath(50)).toBe("/v1/reminders?limit=200&offset=50");
    expect(items[0]?.id).toBe(many(1, 50)[0]?.id);
  });

  it("si el total cambia entre pedidos, recalcula la ventana una vez", async () => {
    get
      .mockResolvedValueOnce({ items: many(REMINDERS_PAGE_LIMIT), total: 250 })
      .mockResolvedValueOnce({ items: many(REMINDERS_PAGE_LIMIT, 50), total: 260 })
      .mockResolvedValueOnce({ items: many(REMINDERS_PAGE_LIMIT, 60), total: 261 });
    const items = await fetchReminders();
    expect(get).toHaveBeenCalledTimes(3);
    expect(get).toHaveBeenNthCalledWith(2, remindersPath(50));
    expect(get).toHaveBeenNthCalledWith(3, remindersPath(60));
    // Una sola vez: aunque el tercero traiga otro total, no sigue pidiendo.
    expect(items[0]?.id).toBe(many(1, 60)[0]?.id);
  });

  it("un contrato roto no pasa", async () => {
    get.mockResolvedValue({ items: [{ ...OUT, status: "otro" }], total: 1 });
    await expect(fetchReminders()).rejects.toThrow();
  });
});

describe("createReminder", () => {
  const body = { text: OUT.text, remind_at: OUT.remind_at };

  it("POST /v1/reminders con el body y devuelve el ReminderOut", async () => {
    post.mockResolvedValue({ ...OUT, status: "pending", recurrence: "RRULE:FREQ=DAILY" });
    const reminder = await createReminder({ ...body, recurrence: "RRULE:FREQ=DAILY" });
    expect(post).toHaveBeenCalledWith("/v1/reminders", {
      ...body,
      recurrence: "RRULE:FREQ=DAILY",
    });
    expect(reminder.id).toBe(ID);
  });

  it("no sale vacío, sin huso ni con claves de más", async () => {
    await expect(createReminder({ ...body, text: "" })).rejects.toThrow();
    await expect(createReminder({ ...body, remind_at: "2026-12-14T10:00:00" })).rejects.toThrow();
    await expect(
      createReminder({ ...body, status: "done" } as Parameters<typeof createReminder>[0]),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("patchReminder", () => {
  it("cerrar: PATCH /v1/reminders/{id} con { status: done }", async () => {
    patch.mockResolvedValue(OUT);
    const reminder = await patchReminder(ID, { status: "done" });
    expect(patch).toHaveBeenCalledWith(`/v1/reminders/${ID}`, { status: "done" });
    expect(reminder.status).toBe("done");
  });

  it("deshacer: vuelve a pending", async () => {
    patch.mockResolvedValue({ ...OUT, status: "pending" });
    await patchReminder(ID, { status: "pending" });
    expect(patch).toHaveBeenCalledWith(`/v1/reminders/${ID}`, { status: "pending" });
  });

  it("sent es del scheduler y las claves de más no salen", async () => {
    await expect(
      patchReminder(ID, { status: "sent" } as unknown as Parameters<typeof patchReminder>[1]),
    ).rejects.toThrow();
    await expect(
      patchReminder(ID, { status: "done", user_id: "x" } as unknown as Parameters<
        typeof patchReminder
      >[1]),
    ).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
  });
});

describe("posponer y borrar", () => {
  it("posponer va a su ruta, no al PATCH que cambia toda la serie", async () => {
    post.mockResolvedValue({ ...OUT, status: "pending" });
    const at = "2026-12-14T11:00:00-03:00";
    const was = OUT.remind_at;
    await postponeReminder({ id: ID, remindAt: at, occurrenceAt: was });
    expect(post).toHaveBeenCalledWith(`/v1/reminders/${ID}/postpone`, {
      remind_at: at,
      occurrence_at: was,
    });
    const naive = { id: ID, remindAt: "2026-12-14T11:00:00", occurrenceAt: was };
    await expect(postponeReminder(naive)).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("borrar: DELETE /v1/reminders/{id}", async () => {
    del.mockResolvedValue(undefined);
    await deleteReminder(ID);
    expect(del).toHaveBeenCalledWith(`/v1/reminders/${ID}`);
  });
});
