import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ mocks: false }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  get shouldEnableMocks() {
    return env.mocks;
  },
}));
vi.mock("@ynara/core/features/push", () => ({
  usePushConfig: () => ({ data: undefined, isError: false }),
  savePushSubscription: vi.fn(),
  deletePushSubscription: vi.fn(),
}));

const register = vi.fn(async () => ({}));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.resetModules();
});

async function load(mocks: boolean) {
  env.mocks = mocks;
  Object.defineProperty(navigator, "serviceWorker", {
    value: { register, getRegistration: vi.fn(async () => undefined) },
    configurable: true,
  });
  return import("./usePush");
}

describe("useRegisterPushWorker", () => {
  it("registra /sw.js en la raíz, con la URL de la API", async () => {
    const { useRegisterPushWorker } = await load(false);
    renderHook(() => useRegisterPushWorker(false), { wrapper });
    expect(register).toHaveBeenCalledWith("/sw.js?api=http%3A%2F%2Flocalhost%3A8080", {
      scope: "/",
    });
  });

  it("nunca con mocks: MSW usa el mismo alcance", async () => {
    register.mockClear();
    const { useRegisterPushWorker } = await load(true);
    renderHook(() => useRegisterPushWorker(true), { wrapper });
    expect(register).not.toHaveBeenCalled();
  });
});

describe("usePush", () => {
  it("relee el dispositivo al volver a la pestaña, aunque el dato no haya vencido", async () => {
    const { usePush } = await load(true);
    const { mockPushDevice } = await import("./mockDevice");
    const read = vi.spyOn(mockPushDevice, "read");
    renderHook(() => usePush(), { wrapper });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    focusManager.setFocused(undefined);
  });
});
