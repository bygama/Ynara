import { keepPreviousData, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import {
  EVENT_TIMEOUT_MS,
  useDeleteEventById,
  useEvents,
  useMoveOccurrence,
} from "@ynara/core/features/agenda";
import {
  useConnectGoogleCalendar,
  useDisconnectGoogleCalendar,
  useGoogleCalendarStatus,
  useSyncGoogleCalendar,
} from "@ynara/core/features/integrations";
import {
  type MemoryRefLookup,
  useDeleteMemory,
  useMemoryDetail,
  useMemoryList,
  useMemoryWipeExecute,
  usePatchMemory,
} from "@ynara/core/features/memory";
import { useUpdatePreferences } from "@ynara/core/features/profile";
import { useCreateReminder, useReminders } from "@ynara/core/features/reminders";
import {
  useCreateTask,
  usePatchTask,
  useReorderTasks,
  useToggleTask,
} from "@ynara/core/features/today";
import type { AgendaEvent, Task } from "@ynara/shared-schemas";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMemoryList } from "@/features/memory/mocks";
import { qk } from "@/lib/queryKeys";

/**
 * Los hooks nuevos de `@ynara/core` con un `QueryClient` de verdad: lo que dejan
 * en el cache y lo que invalidan. La red se mockea (se prueba la mecánica).
 */
const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    patch: (...args: unknown[]) => patch(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));

afterEach(() => {
  for (const fn of [get, post, patch, del]) fn.mockReset();
});

const task: Task = {
  id: "0193c001-0000-4000-8000-000000000002",
  title: "Llamar a Juli",
  status: "pending",
  scheduled_at: null,
  duration_min: null,
  mode: "vida",
  priority: "normal",
};

function wrap() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe("usePatchTask", () => {
  it("es optimista y vuelve atrás si el pedido falla", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.today.tasks(), [task]);
    let fail: (err: Error) => void = () => {};
    patch.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { result } = renderHook(() => usePatchTask(), { wrapper });

    act(() => {
      result.current.mutate({ id: task.id, patch: { title: "Llamar a Juli hoy", mode: null } });
    });
    await waitFor(() =>
      expect(client.getQueryData<Task[]>(qk.today.tasks())?.[0]).toMatchObject({
        title: "Llamar a Juli hoy",
        mode: null,
      }),
    );

    act(() => fail(new Error("red")));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<Task[]>(qk.today.tasks())?.[0]).toEqual(task);
  });
});

describe("useCreateTask", () => {
  it("mete la tarea en el cache e invalida tareas, sugerencias y recap", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.today.tasks(), [task]);
    const created = { ...task, id: "0193c001-0000-4000-8000-000000000003", title: "Nueva" };
    post.mockResolvedValue(created);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useCreateTask(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ title: "Nueva" });
    });

    expect(client.getQueryData<Task[]>(qk.today.tasks())?.map((t) => t.id)).toEqual([
      task.id,
      created.id,
    ]);
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([qk.today.tasks(), qk.today.suggestions(), qk.today.recap()]),
    );
  });
});

describe("useUpdatePreferences", () => {
  it("deja el perfil nuevo en `me` y lo invalida", async () => {
    const { client, wrapper } = wrap();
    const user = {
      id: "00000000-0000-4000-8000-000000000001",
      email: "a@example.com",
      display_name: "Mateo",
      onboarding_completed: true,
      retention_sensitive_days: 180,
      preferences: { memory_paused: true },
      created_at: "2026-12-10T12:00:00Z",
      updated_at: "2026-12-10T12:00:00Z",
    };
    patch.mockResolvedValue(user);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useUpdatePreferences(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ memory_paused: true });
    });

    expect(patch).toHaveBeenCalledWith("/v1/users/me", { preferences: { memory_paused: true } });
    expect(client.getQueryData<{ preferences: object }>(qk.profile.me())?.preferences).toEqual({
      memory_paused: true,
    });
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(qk.profile.me());
  });
});

describe("useEvents con rango", () => {
  it("invalidar la lista de la agenda también vuelve a pedir el rango", async () => {
    const { client, wrapper } = wrap();
    get.mockResolvedValue({ items: [], total: 0 });
    const range = { from: "2026-12-14T00:00:00-03:00", to: "2026-12-21T00:00:00-03:00" };
    const { result } = renderHook(() => useEvents(range), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);

    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.agenda.all() });
    });
    expect(get).toHaveBeenCalledTimes(2);
  });
});

const event: AgendaEvent = {
  id: "0193c001-0000-4000-8000-0000000000e1",
  title: "Reunión",
  start_at: "2026-12-15T10:00:00-03:00",
  duration_min: 45,
  mode: null,
  status: "confirmed",
  location: null,
};
const other: AgendaEvent = { ...event, id: "0193c001-0000-4000-8000-0000000000e2" };
const WEEK = { from: "2026-12-14T00:00:00-03:00", to: "2026-12-21T00:00:00-03:00" };
const NEXT_WEEK = { from: "2026-12-21T00:00:00-03:00", to: "2026-12-28T00:00:00-03:00" };

describe("useEvents con keepPreviousData", () => {
  it("al cambiar de semana sigue mostrando la anterior hasta que llega la nueva", async () => {
    const { wrapper } = wrap();
    let release: (value: unknown) => void = () => {};
    get
      .mockResolvedValueOnce({ items: [event], total: 1 })
      .mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const { result, rerender } = renderHook(
      ({ range }) => useEvents(range, { placeholderData: keepPreviousData }),
      { wrapper, initialProps: { range: WEEK } },
    );
    await waitFor(() => expect(result.current.data).toEqual([event]));

    rerender({ range: NEXT_WEEK });
    expect(result.current.data).toEqual([event]);
    expect(result.current.isPlaceholderData).toBe(true);

    act(() => release({ items: [other], total: 1 }));
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
    expect(result.current.data).toEqual([other]);
  });

  it("sin la opción, la semana nueva arranca vacía (la firma de siempre)", async () => {
    const { wrapper } = wrap();
    get
      .mockResolvedValueOnce({ items: [event], total: 1 })
      .mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(({ range }) => useEvents(range), {
      wrapper,
      initialProps: { range: WEEK },
    });
    await waitFor(() => expect(result.current.data).toEqual([event]));
    rerender({ range: NEXT_WEEK });
    expect(result.current.data).toBeUndefined();
  });
});

describe("useReorderTasks", () => {
  const second: Task = { ...task, id: "0193c001-0000-4000-8000-000000000003", title: "Otra" };

  it("reordena al instante y vuelve si el servidor lo rechaza", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.today.tasks(), [task, second]);
    let fail: (reason: unknown) => void = () => {};
    post.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const { result } = renderHook(() => useReorderTasks(), { wrapper });

    act(() => result.current.mutate([second.id, task.id]));
    await waitFor(() =>
      expect(client.getQueryData(qk.today.tasks())).toEqual([
        { ...second, position: 0 },
        { ...task, position: 1 },
      ]),
    );

    fail(new ApiError(404, { detail: "tarea no encontrada" }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData(qk.today.tasks())).toEqual([task, second]);
  });
});

describe("useToggleTask", () => {
  it("al asentarse refresca «Cómo te fue hoy», que cuenta lo completado", async () => {
    const { client, wrapper } = wrap();
    patch.mockResolvedValue({ ...task, status: "done" });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useToggleTask(), { wrapper });
    await act(() => result.current.mutateAsync(task));
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(qk.today.recap());
  });
});

describe("useDeleteEventById", () => {
  it("saca el evento de todas las listas de la agenda (con y sin rango) e invalida", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.agenda.all(), [event, other]);
    client.setQueryData(qk.agenda.range(WEEK.from, WEEK.to), [event]);
    client.setQueryData(qk.agenda.range(NEXT_WEEK.from, NEXT_WEEK.to), [other]);
    del.mockResolvedValue("");
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useDeleteEventById(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(event.id);
    });

    expect(del).toHaveBeenCalledWith(`/v1/events/${event.id}`, {
      keepalive: true,
      timeoutMs: EVENT_TIMEOUT_MS,
      repeatable: true,
    });
    expect(client.getQueryData(qk.agenda.all())).toEqual([other]);
    expect(client.getQueryData(qk.agenda.range(WEEK.from, WEEK.to))).toEqual([]);
    expect(client.getQueryData(qk.agenda.range(NEXT_WEEK.from, NEXT_WEEK.to))).toEqual([other]);
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(qk.agenda.all());
  });

  it("un 404 cuenta como borrado: también lo saca", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.agenda.all(), [event]);
    del.mockRejectedValue(new ApiError(404, { detail: "evento no encontrado" }));
    const { result } = renderHook(() => useDeleteEventById(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(event.id);
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueryData(qk.agenda.all())).toEqual([]);
  });

  it("si falla de otra forma, el evento queda en la lista", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.agenda.all(), [event]);
    del.mockRejectedValue(new ApiError(500, {}));
    const { result } = renderHook(() => useDeleteEventById(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(event.id).catch(() => {});
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData(qk.agenda.all())).toEqual([event]);
  });
});

describe("useMoveOccurrence", () => {
  it("vuelve a pedir la agenda, también si la fecha ya no estaba", async () => {
    const { client, wrapper } = wrap();
    const id = "0193c001-0000-4000-8000-0000000000e1";
    const invalidate = vi.spyOn(client, "invalidateQueries");
    post.mockRejectedValue(new ApiError(409, { detail: { code: "occurrence_not_found" } }));
    const { result } = renderHook(() => useMoveOccurrence(), { wrapper });
    const move = {
      occurrence_start: "2026-12-16T19:00:00Z",
      start_at: "2026-12-17T19:00:00Z",
    };
    await act(async () => {
      await expect(result.current.mutateAsync({ id, move })).rejects.toBeInstanceOf(ApiError);
    });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual([qk.agenda.all(), qk.agenda.event(id)]);
  });
});

describe("useReminders", () => {
  it("lee la lista en qk.reminders.all()", async () => {
    const { client, wrapper } = wrap();
    const reminder = {
      id: "0193c001-0000-4000-8000-0000000000b1",
      text: "Llamar a Sofi",
      remind_at: "2026-12-14T10:00:00-03:00",
      status: "pending",
    };
    get.mockResolvedValue({ items: [reminder], total: 1 });
    const { result } = renderHook(() => useReminders(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([reminder]));
    expect(get).toHaveBeenCalledWith("/v1/reminders?limit=200&offset=0");
    expect(client.getQueryData(qk.reminders.all())).toEqual([reminder]);
  });
});

describe("useCreateReminder", () => {
  it("al asentarse, salga bien o mal, refresca la lista", async () => {
    const { client, wrapper } = wrap();
    const body = { text: "Llamar a Sofi", remind_at: "2026-12-14T10:00:00-03:00" };
    const created = { ...body, id: "0193c001-0000-4000-8000-0000000000b1", status: "pending" };
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useCreateReminder(), { wrapper });

    post.mockResolvedValueOnce(created);
    await act(async () => {
      expect(await result.current.mutateAsync(body)).toEqual(created);
    });
    post.mockRejectedValueOnce(new ApiError(429, "demasiados intentos"));
    await act(async () => {
      await expect(result.current.mutateAsync(body)).rejects.toThrow();
    });
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual([
      qk.reminders.all(),
      qk.reminders.all(),
    ]);
  });
});

describe("useMemoryList", () => {
  const list = buildMemoryList(new Date("2026-12-13T12:00:00-03:00"));

  it("trae la lista cruda, con sesión, lo sensible y la retención", async () => {
    const { client, wrapper } = wrap();
    get.mockResolvedValue(list);
    const { result } = renderHook(() => useMemoryList(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledWith("/v1/memory");
    const episode = result.current.data?.episodic.items[0];
    expect(episode).toHaveProperty("session_id");
    expect(episode).toHaveProperty("is_sensitive");
    expect(episode).toHaveProperty("retention_days");
    expect(client.getQueryData(qk.memory.all())).toEqual(result.current.data);
  });

  it("olvidar y borrar todo la vuelven a pedir (misma clave que el timeline)", async () => {
    const { wrapper } = wrap();
    get.mockResolvedValue(list);
    del.mockResolvedValue(undefined);
    post.mockResolvedValue({ semantic: 0, episodic: 0, procedural: 0, total: 0 });
    const ref = list.semantic.items[0]?.id ?? "";
    const { result } = renderHook(
      () => ({
        list: useMemoryList(),
        forget: useDeleteMemory("semantic", ref),
        wipe: useMemoryWipeExecute(),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.forget.mutateAsync();
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));

    await act(async () => {
      await result.current.wipe.mutateAsync({
        expected_semantic: 0,
        expected_episodic: 0,
        expected_procedural: 0,
      });
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  });
});

describe("limpieza de memoria en el cache", () => {
  const list = buildMemoryList(new Date("2026-12-13T12:00:00-03:00"));

  it("olvidar saca el ítem de la lista ya (sin esperar el refetch) y borra las búsquedas", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.memory.all(), list);
    client.setQueryData(qk.memory.search("tesis"), { items: [], total: 0 });
    const gone = list.semantic.items[0];
    const ref = gone?.id ?? "";
    del.mockResolvedValue(undefined);
    // El refetch queda colgado: lo que se ve es lo que dejó el borrado.
    get.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useDeleteMemory("semantic", ref), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });

    const after = client.getQueryData<typeof list>(qk.memory.all());
    expect(after?.semantic.items.some((m) => m.id === ref)).toBe(false);
    expect(after?.semantic.total).toBe(list.semantic.total - 1);
    expect(after?.episodic).toEqual(list.episodic);
    expect(client.getQueryCache().findAll({ queryKey: qk.memory.searches() })).toHaveLength(0);
  });

  it("olvidar una costumbre la encuentra por su key", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.memory.all(), list);
    const habit = list.procedural.items[0];
    del.mockResolvedValue(undefined);
    get.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useDeleteMemory("procedural", habit?.key ?? ""), {
      wrapper,
    });
    await act(async () => {
      await result.current.mutateAsync();
    });
    const after = client.getQueryData<typeof list>(qk.memory.all());
    expect(after?.procedural.items.some((m) => m.key === habit?.key)).toBe(false);
  });

  it("borrar todo vacía detalles, referencias y búsquedas", async () => {
    const { client, wrapper } = wrap();
    const item = list.semantic.items[0];
    client.setQueryData(qk.memory.detail("semantic", item?.id ?? ""), item);
    client.setQueryData(qk.memory.ref("semantic", item?.id ?? ""), { status: "gone" });
    client.setQueryData(qk.memory.search("tesis"), { items: [], total: 0 });
    post.mockResolvedValue({ semantic: 1, episodic: 0, procedural: 0, total: 1 });
    const { result } = renderHook(() => useMemoryWipeExecute(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        expected_semantic: 1,
        expected_episodic: 0,
        expected_procedural: 0,
      });
    });
    const cache = client.getQueryCache();
    expect(cache.findAll({ queryKey: qk.memory.details() })).toHaveLength(0);
    expect(cache.findAll({ queryKey: qk.memory.refs() })).toHaveLength(0);
    expect(cache.findAll({ queryKey: qk.memory.searches() })).toHaveLength(0);
  });
});

describe("useMemoryDetail con enabled", () => {
  it("con enabled: false no pide nada; al habilitarlo, sí", async () => {
    const { wrapper } = wrap();
    const item = buildMemoryList(new Date()).semantic.items[0];
    get.mockResolvedValue(item);
    const { result, rerender } = renderHook(
      ({ enabled }) => useMemoryDetail("semantic", item?.id ?? "", { enabled }),
      { wrapper, initialProps: { enabled: false } },
    );
    expect(result.current.fetchStatus).toBe("idle");
    expect(get).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("privacidad de los recuerdos pedidos por referencia", () => {
  const ref = "0193f000-0000-7000-8000-0000000000aa";
  const found: MemoryRefLookup = {
    status: "found",
    item: {
      id: ref,
      user_id: "0193f000-0000-7000-8000-000000000001",
      content: "Le gusta el café sin azúcar",
      importance: null,
      source_session_id: null,
      created_at: "2026-12-10T12:00:00Z",
      updated_at: "2026-12-10T12:00:00Z",
    },
  };

  it("olvidar un recuerdo lo saca del cache de referencias", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.memory.ref("semantic", ref), found);
    del.mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeleteMemory("semantic", ref), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(client.getQueryData(qk.memory.ref("semantic", ref))).toBeUndefined();
  });

  it("corregir un recuerdo deja el texto nuevo en el cache de referencias", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.memory.ref("semantic", ref), found);
    const updated = { ...found.item, content: "Toma el café con leche" };
    patch.mockResolvedValue(updated);
    const { result } = renderHook(() => usePatchMemory("semantic", ref), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ content: "Toma el café con leche" });
    });
    expect(client.getQueryData<MemoryRefLookup>(qk.memory.ref("semantic", ref))).toEqual({
      status: "found",
      item: updated,
    });
  });

  it("borrar toda la memoria vacía todos los recuerdos pedidos por referencia", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.memory.ref("semantic", ref), found);
    client.setQueryData(qk.memory.ref("episodic", "otro"), { status: "gone" });
    post.mockResolvedValue({ semantic: 1, episodic: 0, procedural: 0, total: 1 });
    const { result } = renderHook(() => useMemoryWipeExecute(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        expected_semantic: 1,
        expected_episodic: 0,
        expected_procedural: 0,
      });
    });
    expect(client.getQueryCache().findAll({ queryKey: qk.memory.refs() })).toHaveLength(0);
  });
});

describe("Google Calendar (ADR-041)", () => {
  const connected = {
    available: true,
    connected: true,
    status: "connected" as const,
    last_synced_at: "2026-12-14T10:00:00-03:00",
    imported_count: 3,
  };
  const imported = [qk.agenda.all(), qk.today.tasks(), qk.today.suggestions(), qk.today.recap()];

  it("el estado va con el token del draft si se pasa, y sin pedido si está deshabilitado", async () => {
    get.mockResolvedValue(connected);
    const { wrapper } = wrap();
    const off = renderHook(() => useGoogleCalendarStatus({ enabled: false }), { wrapper });
    expect(off.result.current.fetchStatus).toBe("idle");
    expect(get).not.toHaveBeenCalled();
    const { result } = renderHook(() => useGoogleCalendarStatus({ token: "tok-draft" }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data?.imported_count).toBe(3));
    expect(get).toHaveBeenCalledWith("/v1/integrations/google-calendar", {
      headers: { Authorization: "Bearer tok-draft" },
    });
  });

  it("conectar deja el estado en el cache e invalida eventos y Hoy", async () => {
    const { client, wrapper } = wrap();
    post.mockResolvedValue(connected);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useConnectGoogleCalendar({ token: "tok" }), { wrapper });
    await act(async () => {
      await result.current.mutateAsync("4/abc");
    });
    expect(client.getQueryData(qk.integrations.googleCalendar())).toEqual(connected);
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(expect.arrayContaining(imported));
  });

  it("sincronizar y desconectar invalidan lo importado; desconectar vacía el estado", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(qk.integrations.googleCalendar(), connected);
    post.mockResolvedValue({ ...connected, imported_count: 5 });
    del.mockResolvedValue(undefined);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const sync = renderHook(() => useSyncGoogleCalendar(), { wrapper });
    await act(async () => {
      await sync.result.current.mutateAsync();
    });
    expect(client.getQueryData(qk.integrations.googleCalendar())).toMatchObject({
      imported_count: 5,
    });
    const disconnect = renderHook(() => useDisconnectGoogleCalendar(), { wrapper });
    await act(async () => {
      await disconnect.result.current.mutateAsync();
    });
    expect(client.getQueryData(qk.integrations.googleCalendar())).toMatchObject({
      available: true,
      connected: false,
      status: null,
      imported_count: 0,
    });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    for (const key of imported) expect(keys).toContainEqual(key);
  });
});
