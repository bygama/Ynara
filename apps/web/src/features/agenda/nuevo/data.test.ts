import type { ReminderOut } from "@ynara/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchReminders, REMINDERS_PAGE } from "./data";

const get = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get: (...args: unknown[]) => get(...args) },
}));

afterEach(() => get.mockReset());

const reminder = (i: number): ReminderOut => ({
  id: `0193f040-0000-7000-8000-${String(i).padStart(12, "0")}`,
  text: `Recordatorio ${i}`,
  remind_at: new Date(2026, 0, 1, 0, i).toISOString(),
  status: "pending",
});

describe("fetchReminders", () => {
  it("con todos en la primera página, un solo pedido", async () => {
    get.mockResolvedValueOnce({ items: [reminder(1)], total: 1 });
    expect(await fetchReminders()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`/v1/reminders?limit=${REMINDERS_PAGE}&offset=0`);
  });

  it("con más de 200, trae la última página (los más nuevos), no los más viejos", async () => {
    const all = Array.from({ length: 250 }, (_, i) => reminder(i));
    get
      .mockResolvedValueOnce({ items: all.slice(0, 200), total: 250 })
      .mockResolvedValueOnce({ items: all.slice(50), total: 250 });
    const got = await fetchReminders();
    expect(get).toHaveBeenLastCalledWith(`/v1/reminders?limit=${REMINDERS_PAGE}&offset=50`);
    expect(got.at(-1)?.text).toBe("Recordatorio 249");
  });
});
