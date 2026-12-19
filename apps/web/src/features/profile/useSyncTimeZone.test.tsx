import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";

const me = vi.hoisted(() => ({ data: undefined as { time_zone: string } | undefined }));
const useMe = vi.hoisted(() => vi.fn());
const syncTimeZone = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ useMe }));
vi.mock("@ynara/core/features/profile", () => ({ syncTimeZone }));

const { useSyncTimeZone } = await import("./useSyncTimeZone");

beforeEach(() => {
  me.data = undefined;
  useMe.mockReset().mockImplementation(() => ({ data: me.data }));
  syncTimeZone.mockReset().mockResolvedValue(undefined);
  useUserStore.setState({ token: "viejo" });
});

describe("useSyncTimeZone", () => {
  it("alinea cuando llega el perfil, con el token vigente y una sola vez", () => {
    const { rerender } = renderHook(() => useSyncTimeZone(true));
    expect(syncTimeZone).not.toHaveBeenCalled();

    // Cargar el perfil renovó el token.
    act(() => useUserStore.setState({ token: "nuevo" }));
    me.data = { time_zone: "UTC" };
    rerender();
    rerender();

    expect(syncTimeZone).toHaveBeenCalledTimes(1);
    expect(syncTimeZone).toHaveBeenCalledWith({ time_zone: "UTC" }, "nuevo");
  });

  it("sin sesión no pide el perfil ni manda nada", () => {
    me.data = { time_zone: "UTC" };
    renderHook(() => useSyncTimeZone(false));

    expect(useMe).toHaveBeenCalledWith({ enabled: false });
    expect(syncTimeZone).not.toHaveBeenCalled();
  });
});
