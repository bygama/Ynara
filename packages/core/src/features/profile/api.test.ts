import { beforeEach, describe, expect, it, vi } from "vitest";

const patch = vi.fn();
vi.mock("../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api")>()),
  api: { patch },
}));

const { SessionChangedError } = await import("../../api");
const { retryChallenge, updatePreferences } = await import("./api");

const USER = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "a@example.com",
  display_name: "Mateo",
  onboarding_completed: true,
  retention_sensitive_days: 180,
  preferences: { theme: "light", voice_speed: 1.1, memory_paused: true },
  created_at: "2026-12-10T12:00:00Z",
  updated_at: "2026-12-10T12:00:00Z",
};

beforeEach(() => {
  patch.mockReset();
});

describe("retryChallenge", () => {
  it("prueba una vez más, salvo que haya entrado otra cuenta", () => {
    expect(retryChallenge(0, new Error("red"))).toBe(true);
    expect(retryChallenge(1, new Error("red"))).toBe(false);
    expect(retryChallenge(0, new SessionChangedError())).toBe(false);
  });
});

describe("updatePreferences", () => {
  it("PATCH /v1/users/me con solo `preferences` (el servidor mergea)", async () => {
    patch.mockResolvedValue(USER);
    const user = await updatePreferences({
      voice_speed: 1.1,
      memory_paused: true,
      a11y: { motion: "reduce" },
    });
    expect(patch).toHaveBeenCalledWith("/v1/users/me", {
      preferences: { voice_speed: 1.1, memory_paused: true, a11y: { motion: "reduce" } },
    });
    expect(user.preferences.memory_paused).toBe(true);
  });

  it("la velocidad de la voz va de 0.8 a 1.3", async () => {
    await expect(updatePreferences({ voice_speed: 1.5 })).rejects.toThrow();
    await expect(updatePreferences({ voice_speed: 0.7 })).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
  });

  it("no manda claves de más (los modos de interés no se tocan por acá)", async () => {
    await expect(
      updatePreferences({ interested_modes: ["vida"] } as unknown as Parameters<
        typeof updatePreferences
      >[0]),
    ).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
  });
});
