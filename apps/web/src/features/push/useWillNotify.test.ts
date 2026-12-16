import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => ({ state: "on" as string }));
const me = vi.hoisted(() => ({
  data: undefined as { preferences: Record<string, unknown> } | undefined,
}));
vi.mock("./usePush", () => ({ usePush: () => push }));
vi.mock("@/features/profile/api", () => ({ useMe: () => me }));

const { useWillNotify } = await import("./useWillNotify");

beforeEach(() => {
  push.state = "on";
  me.data = { preferences: {} };
});

describe("useWillNotify", () => {
  it("promete solo con la suscripción activa y el tipo prendido (sin la clave, prendido)", () => {
    expect(renderHook(() => useWillNotify("notify_reminders")).result.current).toBe(true);
    me.data = { preferences: { notify_reminders: false } };
    expect(renderHook(() => useWillNotify("notify_reminders")).result.current).toBe(false);
  });

  it("en la duda no promete: apagado, cargando o sin la cuenta", () => {
    for (const state of ["off", "loading", "denied", "unsupported"]) {
      push.state = state;
      expect(renderHook(() => useWillNotify("notify_reminders")).result.current).toBe(false);
    }
    push.state = "on";
    me.data = undefined;
    expect(renderHook(() => useWillNotify("notify_reminders")).result.current).toBe(false);
  });
});
