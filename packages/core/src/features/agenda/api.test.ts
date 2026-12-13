import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../api", () => ({ api: { get } }));

const { eventsPath, fetchEvents } = await import("./api");
const { qk } = await import("../../query-keys");

beforeEach(() => {
  get.mockReset();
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
