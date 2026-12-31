import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import { useCreateTask, usePatchTask, useReorderTasks, useTasks } from "@ynara/core/features/today";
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
    expect(patch.mock.calls[0]?.slice(0, 2)).toEqual([`/v1/tasks/${task.id}`, { status: "done" }]);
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

describe("un cambio espera solo a los suyos", () => {
  const other: Task = { ...task, id: "0193c001-0000-4000-8000-000000000003", title: "Otro" };

  function setupMany() {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    client.setQueryData(qk.today.tasks(), [task, other]);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        toggle: useToggleTask(),
        edit: usePatchTask(),
        reorder: useReorderTasks(),
        remove: useDeleteTask(),
        create: useCreateTask(),
      }),
      { wrapper },
    );
    const waiting: { ok: (value: unknown) => void; fail: (error: Error) => void }[] = [];
    const wait = () => new Promise((ok, fail) => waiting.push({ ok, fail }));
    patch.mockImplementation(wait);
    post.mockImplementation(wait);
    del.mockImplementation(wait);
    const lists = vi.spyOn(client, "invalidateQueries");
    const asked = () =>
      lists.mock.calls.filter(([f]) => f?.queryKey?.join() === qk.today.tasks().join()).length;
    return { client, result, waiting, asked };
  }
  const soon = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

  it("uno que no contesta nunca no frena a los otros", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    act(() => result.current.edit.mutate({ id: other.id, patch: { title: "Corregido" } }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await act(async () => waiting[1]?.ok({ ...other, title: "Corregido" }));
    await waitFor(() => expect(result.current.edit.isSuccess).toBe(true));
    expect(read(client)?.map((t) => [t.title, t.status])).toEqual([
      [task.title, "done"],
      ["Corregido", "pending"],
    ]);
  });

  it("a los 15 segundos sin respuesta falla: vuelve atrás, sale el que esperaba y se pide la lista", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { client, result, waiting, asked } = setupMany();
      act(() => result.current.toggle.mutate(task));
      await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
      act(() => result.current.edit.mutate({ id: task.id, patch: { title: "Corregido" } }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      expect(patch).toHaveBeenCalledTimes(1);
      await act(async () => void (await vi.advanceTimersByTimeAsync(6_000)));
      expect(result.current.toggle.isError).toBe(true);
      expect((patch.mock.calls[0]?.[2] as RequestInit).signal?.aborted).toBe(true);
      expect(read(client)?.[0]).toMatchObject({ status: "pending", title: "Corregido" });
      expect(patch).toHaveBeenCalledTimes(2);
      expect(asked()).toBe(0);
      await act(async () => waiting[1]?.ok({ ...task, title: "Corregido" }));
      await waitFor(() => expect(asked()).toBe(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("el orden espera a los que mueve", async () => {
    const { result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    act(() => result.current.reorder.mutate([other.id, task.id]));
    await soon();
    expect(post).not.toHaveBeenCalled();
    await act(async () => waiting[0]?.ok({ ...task, status: "done" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  });

  it("si fallan dos cambios sobre lo mismo, vuelve lo último confirmado", async () => {
    const { client, result, waiting } = setupMany();
    for (const title of ["Uno", "Dos"]) {
      act(() => result.current.edit.mutate({ id: task.id, patch: { title } }));
      await waitFor(() => expect(read(client)?.[0]?.title).toBe(title));
    }
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await act(async () => waiting[1]?.fail(new Error("boom")));
    await waitFor(() => expect(read(client)?.[0]?.title).toBe(task.title));
  });

  it("si se guardó el primero y falla el segundo, queda el primero", async () => {
    const { client, result, waiting } = setupMany();
    for (const title of ["Uno", "Dos", "Tres"]) {
      act(() => result.current.edit.mutate({ id: task.id, patch: { title } }));
      await waitFor(() => expect(read(client)?.[0]?.title).toBe(title));
    }
    await act(async () => waiting[0]?.ok({ ...task, title: "Uno" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await act(async () => waiting[1]?.fail(new Error("boom")));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(3));
    await act(async () => waiting[2]?.fail(new Error("boom")));
    await waitFor(() => expect(read(client)?.[0]?.title).toBe("Uno"));
  });

  it("si fallan dos órdenes seguidos, vuelve el de antes del primero", async () => {
    const { client, result, waiting } = setupMany();
    const third = { ...task, id: "0193c001-0000-4000-8000-000000000004", title: "Tercero" };
    client.setQueryData(qk.today.tasks(), [task, other, third]);
    const ids = () => read(client)?.map((t) => t.id);
    for (const order of [
      [other.id, task.id, third.id],
      [third.id, other.id, task.id],
    ]) {
      act(() => result.current.reorder.mutate(order));
      await waitFor(() => expect(ids()).toEqual(order));
    }
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(ids()).toEqual([third.id, other.id, task.id]);
    await act(async () => waiting[1]?.fail(new Error("boom")));
    await waitFor(() => expect(ids()).toEqual([task.id, other.id, third.id]));
  });

  it("borrar espera al cambio en camino de ese pendiente; si los dos fallan, vuelve lo guardado", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(read(client)?.[0]?.status).toBe("done"));
    act(() => result.current.remove.mutate(task));
    await waitFor(() => expect(read(client)).toHaveLength(1));
    await soon();
    expect(del).not.toHaveBeenCalled();
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    await act(async () => waiting[1]?.fail(new ApiError(500, "boom")));
    await waitFor(() => expect(read(client)?.map((t) => t.status)).toEqual(["pending", "pending"]));
  });

  it("un 404 al cambiarlo es que ya no está: sale de la lista", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await act(async () => waiting[0]?.fail(new ApiError(404, "not_found")));
    await waitFor(() => expect(read(client)?.map((t) => t.id)).toEqual([other.id]));
  });

  it("si dos fallan en el mismo instante, la lista se pide igual", async () => {
    const { result, waiting, asked } = setupMany();
    act(() => {
      result.current.toggle.mutate(task);
      result.current.remove.mutate(other);
    });
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => {
      for (const w of waiting) w.fail(new ApiError(500, "boom"));
    });
    await waitFor(() => expect(asked()).toBe(1));
  });

  it("al cerrarse la página, lo que esperaba su turno sale igual", async () => {
    const { result } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    act(() => result.current.remove.mutate(task));
    await soon();
    expect(del).not.toHaveBeenCalled();
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    window.dispatchEvent(new Event("pageshow"));
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
  });

  it("si cambia la cuenta, lo que esperaba no sale con la sesión de la otra", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    act(() => result.current.edit.mutate({ id: task.id, patch: { title: "Corregido" } }));
    await soon();
    client.clear();
    client.setQueryData(qk.today.tasks(), []);
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await soon();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(read(client)).toEqual([]);
  });

  it("si cambia la cuenta, un borrado que falla no pone la fila en la lista de la otra", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.remove.mutate(task));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    client.clear();
    client.setQueryData(qk.today.tasks(), []);
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await soon();
    expect(read(client)).toEqual([]);
  });

  it("si cambia la cuenta, un alta que contesta tarde no entra en la lista de la otra", async () => {
    const { client, result, waiting } = setupMany();
    act(() => result.current.create.mutate({ title: "Nuevo" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    client.clear();
    client.setQueryData(qk.today.tasks(), []);
    await act(async () => waiting[0]?.ok({ ...task, title: "Nuevo" }));
    await soon();
    expect(result.current.create.isSuccess).toBe(true);
    expect(read(client)).toEqual([]);
  });

  it("si cambia la cuenta sin conexión, no quedan restos de los cambios de la otra", async () => {
    const { client, result, waiting, asked } = setupMany();
    const a = "0193c001-0000-4000-8000-00000000000a";
    const b = "0193c001-0000-4000-8000-00000000000b";
    const ids = () => read(client)?.map((t) => t.id);
    onlineManager.setOnline(false);
    try {
      act(() => result.current.reorder.mutate([other.id, task.id]));
      await waitFor(() => expect(ids()).toEqual([other.id, task.id]));
      client.clear();
      client.setQueryData(qk.today.tasks(), [
        { ...task, id: a },
        { ...task, id: b },
      ]);
    } finally {
      onlineManager.setOnline(true);
    }
    act(() => result.current.reorder.mutate([b, a]));
    await waitFor(() => expect(ids()).toEqual([b, a]));
    await waitFor(() => expect(waiting).toHaveLength(1));
    await act(async () => waiting[0]?.fail(new Error("boom")));
    await waitFor(() => expect(ids()).toEqual([a, b]));
    expect(asked()).toBe(1);
  });

  it("al quedar oculta la página, lo que esperaba su turno sale igual", async () => {
    const { result } = setupMany();
    act(() => result.current.toggle.mutate(task));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    act(() => result.current.remove.mutate(task));
    await soon();
    expect(del).not.toHaveBeenCalled();
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    state.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(del).toHaveBeenCalledTimes(1);
    // Salió sin turno: si se corta, repetirlo podría pisar a otro que salió con él.
    expect(del.mock.lastCall?.[1].repeatable()).toBe(false);
  });

  it("se puede repetir si se corta, salvo que al ocultarse hayan salido los que esperaban", async () => {
    const { result } = setupMany();
    act(() => result.current.toggle.mutate(task));
    act(() => result.current.remove.mutate(other));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    const canRepeat = [patch.mock.lastCall?.[2], del.mock.lastCall?.[1]].map((i) => i.repeatable);
    expect(canRepeat.map((can) => can())).toEqual([true, true]);
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    state.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(canRepeat.map((can) => can())).toEqual([false, false]);
  });

  it("al volver a una página dormida, el plazo vencido no le gana a la respuesta que ya llegó", async () => {
    vi.useFakeTimers();
    try {
      const { client, result, waiting } = setupMany();
      act(() => result.current.toggle.mutate(task));
      await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
      expect(patch).toHaveBeenCalledTimes(1);
      // El reloj vence primero, y la respuesta se lee después.
      await act(async () => void (await vi.advanceTimersToNextTimerAsync()));
      await act(async () => waiting[0]?.ok({ ...task, status: "done" }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
      expect(result.current.toggle.isSuccess).toBe(true);
      expect(read(client)?.[0]?.status).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pide todos los pendientes que entran en un orden a mano", async () => {
    get.mockResolvedValue({ items: [task], total: 1 });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useTasks(), { wrapper });
    await waitFor(() => expect(read(client)).toHaveLength(1));
    expect(get).toHaveBeenCalledWith("/v1/tasks?limit=200");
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
    expect(del).toHaveBeenCalledWith(
      `/v1/tasks/${task.id}`,
      expect.objectContaining({ keepalive: true }),
    );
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
