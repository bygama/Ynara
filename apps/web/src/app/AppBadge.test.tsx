import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { Task } from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qk } from "@/lib/queryKeys";
import { useUserStore } from "@/stores/user";
import { AppBadge, pendingToday } from "./AppBadge";

const NOW = new Date(2027, 0, 5, 12, 0);
const task = (id: number, over: Partial<Task> = {}): Task => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  title: `Pendiente ${id}`,
  status: "pending",
  scheduled_at: null,
  duration_min: null,
  mode: null,
  priority: "normal",
  ...over,
});
const at = (day: number) => new Date(2027, 0, day, 9, 0).toISOString();

const setAppBadge = vi.fn(async (_count?: number) => undefined);
const clearAppBadge = vi.fn(async () => undefined);

beforeEach(() => {
  setAppBadge.mockClear().mockResolvedValue(undefined);
  clearAppBadge.mockClear().mockResolvedValue(undefined);
  Object.assign(navigator, { setAppBadge, clearAppBadge });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "setAppBadge");
  Reflect.deleteProperty(navigator, "clearAppBadge");
  useUserStore.getState().reset();
});

describe("el número del ícono", () => {
  it("cuenta lo de hoy y lo vencido sin hacer, no lo hecho ni lo de más adelante", () => {
    const tasks = [
      task(1),
      task(2, { scheduled_at: at(5) }),
      task(3, { scheduled_at: at(3) }),
      task(4, { scheduled_at: at(9) }),
      task(5, { status: "done", scheduled_at: at(5) }),
    ];
    expect(pendingToday(tasks, NOW)).toBe(3);
  });

  it("sigue la lista de Hoy y se borra al cerrar la sesión", async () => {
    useUserStore.setState({ token: "t" });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <AppBadge />
      </QueryClientProvider>,
    );
    expect(setAppBadge).not.toHaveBeenCalled();

    act(() => void client.setQueryData(qk.today.tasks(), [task(1), task(2)]));
    await vi.waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(2));

    act(() => void client.setQueryData(qk.today.tasks(), [task(1, { status: "done" })]));
    await vi.waitFor(() => expect(clearAppBadge).toHaveBeenCalledTimes(1));

    act(() => void client.setQueryData(qk.today.tasks(), [task(1)]));
    await vi.waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(1));
    act(() => useUserStore.getState().reset());
    expect(clearAppBadge).toHaveBeenCalledTimes(2);
  });

  it("al cambiar de cuenta se borra el de la anterior, hasta saber el de la nueva", async () => {
    useUserStore.setState({ userId: "a", token: "ta" });
    const client = new QueryClient();
    client.setQueryData(qk.today.tasks(), [task(1), task(2)]);
    render(
      <QueryClientProvider client={client}>
        <AppBadge />
      </QueryClientProvider>,
    );
    expect(setAppBadge).toHaveBeenLastCalledWith(2);
    act(() => useUserStore.setState({ userId: "b", token: "tb" }));
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
    expect(setAppBadge).toHaveBeenCalledTimes(1);
  });

  it("donde el navegador no lo permite no hace nada", () => {
    Reflect.deleteProperty(navigator, "setAppBadge");
    expect(() =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AppBadge />
        </QueryClientProvider>,
      ),
    ).not.toThrow();
  });
});
