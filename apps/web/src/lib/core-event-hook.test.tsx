import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import { useDeleteEventById, useEvent, usePatchEventById } from "@ynara/core/features/agenda";
import type { AgendaEvent } from "@ynara/shared-schemas";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** `useEvent` con un `QueryClient` de verdad: sigue a las ediciones y al borrado. */
const get = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    get: (...args: unknown[]) => get(...args),
    patch: (...args: unknown[]) => patch(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));

const event: AgendaEvent = {
  id: "0193d001-0000-4000-8000-000000000001",
  title: "Clase",
  start_at: "2026-12-16T18:30:00+00:00",
  duration_min: 60,
  mode: null,
  status: "confirmed",
  location: null,
};

function wrap() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  for (const fn of [get, patch, del]) fn.mockReset();
  get.mockResolvedValue(event);
});

describe("useEvent", () => {
  it("sin id no pide nada", () => {
    renderHook(() => useEvent(null), { wrapper: wrap() });
    expect(get).not.toHaveBeenCalled();
  });

  it("se refresca al editarlo", async () => {
    const { result } = renderHook(
      () => ({ event: useEvent(event.id), edit: usePatchEventById() }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.event.data?.title).toBe("Clase"));

    const renamed = { ...event, title: "Clase de Redes" };
    patch.mockResolvedValue(renamed);
    get.mockResolvedValue(renamed);
    await act(() =>
      result.current.edit.mutateAsync({ id: event.id, patch: { title: renamed.title } }),
    );

    await waitFor(() => expect(result.current.event.data?.title).toBe("Clase de Redes"));
  });

  it("editarlo se repite si se corta solo cuando lo pide quien manda de a uno", async () => {
    patch.mockResolvedValue(event);
    const { result } = renderHook(
      () => ({ queued: usePatchEventById({ repeatable: true }), loose: usePatchEventById() }),
      { wrapper: wrap() },
    );
    const vars = { id: event.id, patch: { title: "Clase" } };
    await act(() => result.current.queued.mutateAsync(vars));
    expect(patch.mock.lastCall?.[2]).toMatchObject({ repeatable: true });
    await act(() => result.current.loose.mutateAsync(vars));
    expect(patch.mock.lastCall?.[2]?.repeatable).toBeUndefined();
  });

  it("al borrarlo queda en null, sin que la limpieza de las listas lo rompa", async () => {
    const { result } = renderHook(
      () => ({ event: useEvent(event.id), remove: useDeleteEventById() }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.event.isSuccess).toBe(true));

    del.mockResolvedValue("");
    get.mockRejectedValue(new ApiError(404, { detail: "evento no encontrado" }));
    await act(() => result.current.remove.mutateAsync(event.id));

    await waitFor(() => expect(result.current.event.data).toBeNull());
  });
});
