import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Con mocks, el dispositivo simulado (el SW real no corre en jsdom).
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  shouldEnableMocks: true,
}));
const core = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@ynara/core/features/push", () => ({
  usePushConfig: () => ({ data: { public_key: "AQIDBA" }, isError: false }),
  savePushSubscription: core.save,
  deletePushSubscription: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/kit/ToastStack", () => ({ useToast: () => toast }));

const { NUDGE_KEY, useNudgeClock, usePushNudge } = await import("./PushNudge");
const { MOCK_SEED_KEY, resetMockPushDevice } = await import("./mockDevice");

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

function setup(answer: NotificationPermission) {
  localStorage.setItem(MOCK_SEED_KEY, JSON.stringify({ answer }));
  resetMockPushDevice();
  const onClosed = vi.fn();
  // Como Hoy: el plazo corre mientras la propuesta está a la vista.
  const hook = renderHook(
    () => {
      const nudge = usePushNudge(true, onClosed);
      useNudgeClock(nudge.show);
      return nudge;
    },
    { wrapper },
  );
  return { ...hook, onClosed };
}

beforeEach(() => {
  localStorage.clear();
  core.save.mockReset().mockResolvedValue(undefined);
});

describe("usePushNudge", () => {
  it("se muestra y empieza a correr el plazo de tres días", async () => {
    const { result } = setup("granted");
    await waitFor(() => expect(result.current.show).toBe(true));
    expect(localStorage.getItem(NUDGE_KEY)).toMatch(/^since:\d+$/);
  });

  it.each([
    ["granted", "Listo, te aviso a la hora."],
    ["denied", "Están bloqueados en este navegador. Se permiten desde los ajustes del sitio."],
    ["default", "No se prendieron. Probá de nuevo cuando quieras."],
  ] as const)("cualquier respuesta (%s) lo cierra para siempre", async (answer, text) => {
    const { result, onClosed } = setup(answer);
    await waitFor(() => expect(result.current.show).toBe(true));
    await act(() => result.current.accept());
    expect(toast).toHaveBeenLastCalledWith(text);
    expect(result.current.show).toBe(false);
    expect(localStorage.getItem(NUDGE_KEY)).toBe("closed");
    expect(onClosed).toHaveBeenCalled();
  });

  it("si falla, no se cierra: no fue una respuesta", async () => {
    core.save.mockRejectedValue(new Error("500"));
    const { result, onClosed } = setup("granted");
    await waitFor(() => expect(result.current.show).toBe(true));
    await act(() => result.current.accept());
    expect(toast).toHaveBeenLastCalledWith("No pude prender los avisos. Probá de nuevo.", {
      variant: "error",
    });
    expect(localStorage.getItem(NUDGE_KEY)).not.toBe("closed");
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("tapada por otra propuesta, el plazo no corre", async () => {
    localStorage.setItem(MOCK_SEED_KEY, JSON.stringify({ answer: "granted" }));
    resetMockPushDevice();
    const { result } = renderHook(() => usePushNudge(true), { wrapper });
    await waitFor(() => expect(result.current.show).toBe(true));
    expect(localStorage.getItem(NUDGE_KEY)).toBeNull();
  });

  it("en el primer uso lee el dispositivo aunque no haya nada por delante", async () => {
    localStorage.setItem(MOCK_SEED_KEY, JSON.stringify({ answer: "granted" }));
    resetMockPushDevice();
    const { result } = renderHook(() => usePushNudge(false, undefined, { firstUse: true }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.status).toBe("offer"));
    // El empujón de siempre no sale sin nada por delante: lo ofrece el paso.
    expect(result.current.show).toBe(false);
    await act(() => result.current.accept("Listo, avisos prendidos."));
    expect(toast).toHaveBeenLastCalledWith("Listo, avisos prendidos.");
    expect(result.current.status).toBe("closed");
  });

  it("sin nada por delante ni primer uso, ni siquiera mira el dispositivo", () => {
    const { result } = renderHook(() => usePushNudge(false), { wrapper });
    expect(result.current.deciding).toBe(false);
    expect(result.current.show).toBe(false);
  });

  it("vencido el plazo, no aparece", () => {
    localStorage.setItem(NUDGE_KEY, `since:${Date.now() - 4 * 24 * 60 * 60 * 1000}`);
    const { result } = setup("granted");
    expect(result.current.show).toBe(false);
    expect(result.current.deciding).toBe(false);
  });
});
