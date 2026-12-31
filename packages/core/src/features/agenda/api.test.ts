import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const del = vi.fn();
const post = vi.fn();
// El `ApiError` de verdad: `deleteEventById` lo distingue con `instanceof`.
vi.mock("../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api")>()),
  api: { get, delete: del, post },
}));

const {
  deleteEventById,
  EVENT_TIMEOUT_MS,
  eventsPath,
  fetchEventById,
  fetchEvents,
  isOccurrenceNotFoundError,
  moveOccurrence,
} = await import("./api");
const { ApiError } = await import("../../api");
const { qk } = await import("../../query-keys");

beforeEach(() => {
  get.mockReset();
  del.mockReset();
  post.mockReset();
});

describe("deleteEventById", () => {
  const ID = "00000000-0000-4000-8000-0000000000e1";

  it("DELETE /v1/events/{id} con keepalive (sale aunque se cierre la pestaña), plazo y repetible", async () => {
    del.mockResolvedValue("");
    await deleteEventById(ID);
    expect(del).toHaveBeenCalledWith(`/v1/events/${ID}`, {
      keepalive: true,
      timeoutMs: EVENT_TIMEOUT_MS,
      repeatable: true,
    });
  });

  it("un 404 cuenta como borrado (ya no estaba)", async () => {
    del.mockRejectedValue(new ApiError(404, { detail: "evento no encontrado" }));
    await expect(deleteEventById(ID)).resolves.toBeUndefined();
  });

  it("otro error sí falla", async () => {
    del.mockRejectedValue(new ApiError(500, {}));
    await expect(deleteEventById(ID)).rejects.toMatchObject({ status: 500 });
    del.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(deleteEventById(ID)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("fetchEventById", () => {
  const event = {
    id: "00000000-0000-4000-8000-0000000000e1",
    title: "Clase",
    start_at: "2026-12-16T18:30:00+00:00",
    duration_min: 60,
    mode: null,
    status: "confirmed",
    location: null,
  };

  it("GET /v1/events/{id}, validado", async () => {
    get.mockResolvedValue(event);
    expect(await fetchEventById(event.id)).toEqual(event);
    expect(get).toHaveBeenCalledWith(`/v1/events/${event.id}`, { timeoutMs: EVENT_TIMEOUT_MS });
  });

  it("un 404 es que ya no está; otro error se propaga", async () => {
    get.mockRejectedValue(new ApiError(404, { detail: "evento no encontrado" }));
    expect(await fetchEventById(event.id)).toBeNull();
    get.mockRejectedValue(new ApiError(500, {}));
    await expect(fetchEventById(event.id)).rejects.toMatchObject({ status: 500 });
  });
});

describe("eventsPath", () => {
  it("sin rango, la lista de siempre", () => {
    expect(eventsPath()).toBe("/v1/events");
  });

  it("el + del huso viaja como %2B (sin escapar, el servidor lo leería como espacio)", () => {
    const path = eventsPath({ from: "2026-12-14T00:00:00-03:00", to: "2026-12-21T00:00:00+05:30" });
    expect(path).toBe(
      "/v1/events?from=2026-12-14T00%3A00%3A00-03%3A00&to=2026-12-21T00%3A00%3A00%2B05%3A30&limit=200",
    );
    expect(path).not.toContain("+");
    const params = new URL(path, "http://x").searchParams;
    expect(params.get("to")).toBe("2026-12-21T00:00:00+05:30");
  });
});

describe("fetchEvents", () => {
  it("pide el rango y devuelve los items validados", async () => {
    get.mockResolvedValue({ items: [], total: 0 });
    const items = await fetchEvents({ from: "2026-12-14T00:00:00Z", to: "2026-12-21T00:00:00Z" });
    expect(get).toHaveBeenCalledWith(
      "/v1/events?from=2026-12-14T00%3A00%3A00Z&to=2026-12-21T00%3A00%3A00Z&limit=200",
    );
    expect(items).toEqual([]);
  });

  it("no sale con un rango sin huso, al revés o vacío", async () => {
    await expect(
      fetchEvents({ from: "2026-12-14T00:00:00", to: "2026-12-21T00:00:00Z" }),
    ).rejects.toThrow();
    await expect(
      fetchEvents({ from: "2026-12-21T00:00:00Z", to: "2026-12-14T00:00:00Z" }),
    ).rejects.toThrow();
    await expect(
      fetchEvents({ from: "2026-12-14T00:00:00Z", to: "2026-12-14T00:00:00Z" }),
    ).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});

describe("qk.agenda.range", () => {
  it("cuelga de qk.agenda.all(): invalidar la lista alcanza a los rangos", () => {
    const all = qk.agenda.all();
    const range = qk.agenda.range("a", "b");
    expect(range.slice(0, all.length)).toEqual([...all]);
  });
});

describe("moveOccurrence", () => {
  const ID = "00000000-0000-4000-8000-0000000000e1";
  const move = {
    occurrence_start: "2026-12-16T19:00:00.000Z",
    start_at: "2026-12-17T10:00:00-03:00",
  };
  const event = {
    id: ID,
    title: "Gimnasio",
    start_at: "2026-12-02T19:00:00Z",
    duration_min: 60,
    mode: null,
    status: "confirmed",
    location: null,
    time_zone: "America/Argentina/Buenos_Aires",
    recurrence: ["RRULE:FREQ=WEEKLY", "EXDATE:20261216T190000Z"],
  };

  it("manda la fecha y a dónde va, y devuelve la serie y el suelto", async () => {
    const moved = { series: event, event: { ...event, recurrence: null } };
    post.mockResolvedValue(moved);
    await expect(moveOccurrence(ID, move)).resolves.toEqual(moved);
    expect(post).toHaveBeenCalledWith(`/v1/events/${ID}/occurrences/move`, move, {
      timeoutMs: EVENT_TIMEOUT_MS,
    });
  });

  it("distingue la fecha que ya no está del resto de los errores", () => {
    const error = (status: number, code: string) => new ApiError(status, { detail: { code } });
    expect(isOccurrenceNotFoundError(error(409, "occurrence_not_found"))).toBe(true);
    expect(isOccurrenceNotFoundError(error(409, "event_read_only"))).toBe(false);
    expect(isOccurrenceNotFoundError(new ApiError(404, { detail: "evento no encontrado" }))).toBe(
      false,
    );
    expect(isOccurrenceNotFoundError(new TypeError("Failed to fetch"))).toBe(false);
  });
});
