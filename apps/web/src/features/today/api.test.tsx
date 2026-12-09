import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import type { Task } from "@ynara/shared-schemas";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { qk } from "@/lib/queryKeys";
import { useDeleteTask, useToggleTask } from "./api";

// Mockeamos el fetcher: el test verifica la mecánica optimista del hook, no la
// red. `patch` devuelve la tarea ya flipeada (lo que haría el backend).
// El hook vive en @ynara/core (ADR-012) e importa `api` desde @ynara/core/api,
// así que el mock apunta ahí (no a @/lib/api).
const patch = vi.fn();
const del = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    patch: (...args: unknown[]) => patch(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));

const task: Task = {
  id: "0193c001-0000-4000-8000-000000000002",
  title: "Llamada con equipo de diseño",
  status: "pending",
  scheduled_at: new Date(2026, 4, 7, 14, 0).toISOString(),
  duration_min: 45,
};

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(qk.today.tasks(), [task]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useToggleTask(), { wrapper });
  return { client, result };
}

const read = (client: QueryClient) => client.getQueryData<Task[]>(qk.today.tasks());

afterEach(() => {
  patch.mockReset();
  del.mockReset();
});

describe("useToggleTask", () => {
  it("actualiza el cache de forma optimista al togglear", async () => {
    // Nunca resuelve: aislamos el frame optimista (onMutate) del settle.
    patch.mockReturnValue(new Promise(() => {}));
    const { client, result } = setup();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(read(client)?.[0]?.status).toBe("done"));
  });

  it("revierte el cache si el PATCH falla", async () => {
    patch.mockRejectedValue(new Error("boom"));
    const { client, result } = setup();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(read(client)?.[0]?.status).toBe("pending");
  });

  it("confirma el estado que devuelve el server al tener éxito", async () => {
    patch.mockResolvedValue({ ...task, status: "done" });
    const { client, result } = setup();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(read(client)?.[0]?.status).toBe("done");
    expect(patch).toHaveBeenCalledWith(`/v1/tasks/${task.id}`, { status: "done" });
  });
});

describe("useDeleteTask", () => {
  function setupDelete() {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    client.setQueryData(qk.today.tasks(), [task]);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDeleteTask(), { wrapper });
    return { client, result };
  }

  it("saca la tarea del cache al instante y pide DELETE /v1/tasks/{id}", async () => {
    del.mockReturnValue(new Promise(() => {}));
    const { client, result } = setupDelete();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(read(client)).toEqual([]));
    expect(del).toHaveBeenCalledWith(`/v1/tasks/${task.id}`, { keepalive: true });
  });

  it("devuelve la tarea al cache si el DELETE falla", async () => {
    del.mockRejectedValue(new ApiError(500, "boom"));
    const { client, result } = setupDelete();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(read(client)).toEqual([task]);
  });

  it("un 404 cuenta como borrada: ya no estaba", async () => {
    del.mockRejectedValue(new ApiError(404, "tarea no encontrada"));
    const { client, result } = setupDelete();

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(read(client)).toEqual([]);
  });

  it("al asentarse refresca las tareas, las sugerencias y el recap", async () => {
    del.mockResolvedValue(undefined);
    const { client, result } = setupDelete();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    act(() => {
      result.current.mutate(task);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([qk.today.tasks(), qk.today.suggestions(), qk.today.recap()]),
    );
  });
});
