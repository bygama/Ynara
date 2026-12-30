import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import { usePatchTask, useReorderTasks, useTasks } from "@ynara/core/features/today";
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
const post = vi.fn();
const get = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    patch: (...args: unknown[]) => patch(...args),
    post: (...args: unknown[]) => post(...args),
    get: (...args: unknown[]) => get(...args),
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
  post.mockReset();
  get.mockReset();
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

describe("varios cambios de pendientes a la vez", () => {
  const other: Task = { ...task, id: "0193c001-0000-4000-8000-000000000003", title: "Otro" };

  /** Cada pedido queda esperando: el test decide cuándo y cómo contesta cada uno. */
  function setupMany(first: Task = task) {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    client.setQueryData(qk.today.tasks(), [first, other]);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        toggle: useToggleTask(),
        edit: usePatchTask(),
        reorder: useReorderTasks(),
        remove: useDeleteTask(),
      }),
      { wrapper },
    );
    const waiting: { ok: (value: unknown) => void; fail: (error: Error) => void }[] = [];
    const wait = () => new Promise((ok, fail) => waiting.push({ ok, fail }));
    patch.mockImplementation(wait);
    post.mockImplementation(wait);
    del.mockImplementation(wait);
    return { client, result, waiting };
  }

  it("dos toques seguidos salen en orden, y el segundo espera al primero", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(read(client)?.[0]?.status).toBe("done"));
    act(() => result.current.toggle.mutate({ ...task, status: "done" }));
    // Se ve enseguida, aunque el pedido todavía no salió.
    await waitFor(() => expect(read(client)?.[0]?.status).toBe("pending"));
    expect(patch.mock.calls.map(([, body]) => body)).toEqual([{ status: "done" }]);
    await act(async () => waiting[0]?.ok({ ...task, status: "done" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]?.[1]).toEqual({ status: "pending" });
    expect(read(client)?.[0]?.status).toBe("pending");
  });

  it("si uno falla vuelve solo esa fila, y no se pide la lista hasta que termina el último", async () => {
    const { client, result, waiting } = setupMany();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const lists = () =>
      invalidate.mock.calls.filter(([f]) => f?.queryKey?.join() === qk.today.tasks().join());
    act(() => result.current.toggle.mutate(task));
    act(() => result.current.edit.mutate({ id: other.id, patch: { title: "Otro, corregido" } }));
    await waitFor(() => expect(read(client)?.[1]?.title).toBe("Otro, corregido"));
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(read(client)?.map((t) => [t.title, t.status])).toEqual([
      [task.title, "pending"],
      ["Otro, corregido", "pending"],
    ]);
    expect(lists()).toHaveLength(0);
    await act(async () => waiting[1]?.ok({ ...other, title: "Otro, corregido" }));
    await waitFor(() => expect(lists()).toHaveLength(1));
  });

  it("una lista que llega en el medio no pisa lo optimista; la de después sí se toma", async () => {
    const { client, waiting, result } = setupMany();
    get.mockResolvedValue({ items: [task, other], total: 2 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useTasks(), { wrapper });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(read(client)?.[0]?.status).toBe("done"));
    // Lo que hace volver a la ventana, u otra pantalla que la invalida.
    await act(async () => client.refetchQueries({ queryKey: qk.today.tasks() }));
    expect(read(client)?.[0]?.status).toBe("done");
    const renamed = { ...other, title: "Cambió en otro lado" };
    get.mockResolvedValue({ items: [{ ...task, status: "done" }, renamed], total: 2 });
    await act(async () => waiting[0]?.ok({ ...task, status: "done" }));
    await waitFor(() => expect(read(client)?.[1]?.title).toBe(renamed.title));
  });

  it("si falla un cambio que otro ya pisó, queda el último", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.edit.mutate({ id: task.id, patch: { title: "Uno" } }));
    await waitFor(() => expect(read(client)?.[0]?.title).toBe("Uno"));
    act(() => result.current.edit.mutate({ id: task.id, patch: { title: "Dos" } }));
    await waitFor(() => expect(read(client)?.[0]?.title).toBe("Dos"));
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(read(client)?.[0]?.title).toBe("Dos");
  });

  it("si el orden no se guarda, vuelve el orden sin deshacer lo que se tildó", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.reorder.mutate([other.id, task.id]));
    await waitFor(() => expect(read(client)?.[0]?.id).toBe(other.id));
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(read(client)?.[1]?.status).toBe("done"));
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(read(client)?.[0]?.id).toBe(task.id));
    expect(read(client)?.map((t) => t.status)).toEqual(["done", "pending"]);
  });

  it("si no se pudo borrar, vuelve esa fila a su lugar y nada más", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.remove.mutate(task));
    await waitFor(() => expect(read(client)).toHaveLength(1));
    act(() => result.current.edit.mutate({ id: other.id, patch: { title: "Otro, corregido" } }));
    await waitFor(() => expect(read(client)?.[0]?.title).toBe("Otro, corregido"));
    await act(async () => waiting[0]?.fail(new ApiError(500, "boom")));
    await waitFor(() =>
      expect(read(client)?.map((t) => t.title)).toEqual([task.title, "Otro, corregido"]),
    );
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
