import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROBE_INTERVAL_MS, probeUrl, useOnline } from "./useOnline";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Deja correr las promesas pendientes (la prueba es asíncrona). */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useOnline", () => {
  it("arranca en línea aunque el navegador diga que no, hasta que la prueba falle", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);
    await settle();
    expect(result.current).toBe(false);
  });

  it("sin conexión, vuelve a probar cada 5 s y vuelve en línea cuando el origen contesta", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const probe = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", probe);

    const { result } = renderHook(() => useOnline());
    await settle();
    expect(result.current).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(PROBE_INTERVAL_MS);
    });
    await settle();
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith(
      probeUrl(),
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(probeUrl()).toMatch(/\/v1\/health$/);
    expect(result.current).toBe(true);
  });

  it("con el navegador en línea no prueba nada", () => {
    const probe = vi.fn();
    vi.stubGlobal("fetch", probe);
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });
});
