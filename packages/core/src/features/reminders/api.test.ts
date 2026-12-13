import { beforeEach, describe, expect, it, vi } from "vitest";

const patch = vi.fn();
vi.mock("../../api", () => ({ api: { patch } }));

const { patchReminder } = await import("./api");

const ID = "00000000-0000-4000-8000-0000000000b1";
const OUT = {
  id: ID,
  text: "Llamar a Sofi",
  remind_at: "2026-12-14T10:00:00-03:00",
  status: "done",
};

beforeEach(() => {
  patch.mockReset();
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
