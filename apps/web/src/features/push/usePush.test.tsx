import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ mocks: false }));
const config = vi.hoisted(() => ({ data: undefined as { public_key: string } | undefined }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  get shouldEnableMocks() {
    return env.mocks;
  },
}));
vi.mock("@ynara/core/features/push", () => ({
  usePushConfig: () => ({ data: config.data, isError: false }),
  savePushSubscription: vi.fn(),
  deletePushSubscription: vi.fn(),
  fetchPushConfig: vi.fn(),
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

describe("los avisos después de perder la sesión", () => {
  /** Lo que vive en el navegador y no en la página: sobrevive a volver a cargar. */
  async function signedInAs(userId: string) {
    const push = await load(true);
    const { useUserStore } = await import("@/stores/user");
    const { mockPushDevice } = await import("./mockDevice");
    useUserStore.getState().setAuth({ userId, token: "t" });
    return { ...push, mockPushDevice };
  }

  afterEach(() => localStorage.clear());

  it("vuelven solos al entrar la misma cuenta, no otra", async () => {
    const { syncPush, mockPushDevice } = await signedInAs("a");
    await mockPushDevice.enable("k");
    await syncPush();
    // La cierra el servidor: se va la suscripción.
    await mockPushDevice.forget(null);

    const { useUserStore } = await import("@/stores/user");
    useUserStore.getState().setAuth({ userId: "b", token: "t" });
    await syncPush();
    expect((await mockPushDevice.read()).endpoint).toBeNull();

    useUserStore.getState().setAuth({ userId: "a", token: "t" });
    await syncPush();
    expect((await mockPushDevice.read()).endpoint).not.toBeNull();
  });

  it("si los apagó, no vuelven", async () => {
    const { usePush, syncPush, mockPushDevice } = await signedInAs("a");
    await mockPushDevice.enable("k");
    await syncPush();
    const { result } = renderHook(() => usePush(), { wrapper });
    await act(async () => void (await result.current.toggle(false)));
    await syncPush();
    expect((await mockPushDevice.read()).endpoint).toBeNull();
  });

  it("si cambia la cuenta mientras reintenta, corta sin decir nada", async () => {
    vi.useFakeTimers();
    const { restorePush, mockPushDevice } = await signedInAs("a");
    const sync = vi.spyOn(mockPushDevice, "sync").mockResolvedValue("error");
    const { useUserStore } = await import("@/stores/user");
    const restored = restorePush();
    await vi.advanceTimersByTimeAsync(100);
    useUserStore.getState().setAuth({ userId: "b", token: "t" });
    await vi.runAllTimersAsync();
    expect(await restored).toBe(true);
    expect(sync).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("si sale mientras se mandan, no quedan recordados como prendidos", async () => {
    const { syncPush, usePush, mockPushDevice } = await signedInAs("a");
    const { useUserStore } = await import("@/stores/user");
    const { hadPushOn, rememberPush } = await import("./remembered");
    const leave = () => {
      rememberPush("a", false);
      useUserStore.getState().reset();
    };
    vi.spyOn(mockPushDevice, "sync").mockImplementationOnce(async () => {
      leave();
      return "on";
    });
    await syncPush();
    expect(hadPushOn("a")).toBe(false);

    useUserStore.getState().setAuth({ userId: "a", token: "t" });
    config.data = { public_key: "k" };
    const enable = vi.spyOn(mockPushDevice, "enable").mockImplementationOnce(async () => {
      leave();
      return "on";
    });
    const { result } = renderHook(() => usePush(), { wrapper });
    await waitFor(() => expect(result.current.state).toBe("off"));
    await act(async () => void (await result.current.toggle(true)));
    config.data = undefined;
    expect(enable).toHaveBeenCalledOnce();
    expect(hadPushOn("a")).toBe(false);
  });

  it("si falla volver a mandarla, reintenta; si no hay caso, lo dice", async () => {
    vi.useFakeTimers();
    const { restorePush, mockPushDevice } = await signedInAs("a");
    const sync = vi.spyOn(mockPushDevice, "sync").mockResolvedValue("error");
    const failed = restorePush();
    await vi.runAllTimersAsync();
    expect(await failed).toBe(false);
    expect(sync).toHaveBeenCalledTimes(3);

    sync.mockResolvedValueOnce("error").mockResolvedValue("on");
    const healed = restorePush();
    await vi.runAllTimersAsync();
    expect(await healed).toBe(true);
    vi.useRealTimers();
  });
});
