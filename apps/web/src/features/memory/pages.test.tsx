import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import {
  useDeleteMemory,
  useMemoryPages,
  useMemorySearch,
  useMemoryWipeExecute,
  usePatchMemory,
} from "@ynara/core/features/memory";
import type { MemoryLayer, MemoryList } from "@ynara/shared-schemas";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildFullMemoryList, buildMemoryList } from "./mocks";

/** Un backend chico: pagina como el de verdad (50 por capa, `total` real). */
const backend = vi.hoisted(() => ({
  list: null as unknown,
  calls: [] as string[],
  /** Corre antes de responder cada pedido (para que la lista cambie en el medio). */
  before: null as ((path: string) => void) | null,
}));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    get: async (path: string) => {
      backend.calls.push(path);
      backend.before?.(path);
      const list = backend.list as MemoryList;
      const url = new URL(path, "http://api.test");
      if (url.pathname.endsWith("/search")) {
        const [hit] = list.semantic.items;
        const found = hit && {
          layer: "semantic",
          ref: hit.id,
          snippet: hit.content,
          score: 1,
          occurred_at: hit.created_at,
        };
        return { query: url.searchParams.get("q"), total: 1, results: [found] };
      }
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const page = (layer: MemoryLayer) => ({
        items: list[layer].items.slice(offset, offset + limit),
        total: list[layer].items.length,
      });
      const layer = url.searchParams.get("layer") as MemoryLayer | null;
      return layer
        ? page(layer)
        : {
            semantic: page("semantic"),
            episodic: page("episodic"),
            procedural: page("procedural"),
          };
    },
    delete: async (path: string) => {
      const [, , , layer, ref] = path.split("/");
      const list = backend.list as MemoryList;
      if (layer !== "semantic") throw new Error("solo hechos");
      list.semantic.items = list.semantic.items.filter((m) => m.id !== ref);
    },
    patch: async (path: string, body: { content: string }) => {
      const list = backend.list as MemoryList;
      const item = list.semantic.items.find((m) => path.endsWith(m.id));
      if (!item) throw new Error("no está");
      item.content = body.content;
      return item;
    },
    post: async () => {
      const list = backend.list as MemoryList;
      for (const layer of ["semantic", "episodic", "procedural"] as const) list[layer].items = [];
      return { semantic: 0, episodic: 0, procedural: 0, total: 0 };
    },
  },
}));

const NOW = new Date("2026-12-29T12:00:00Z");
const facts = (list: MemoryList | undefined) => list?.semantic.items.map((m) => m.id) ?? [];
const server = () => backend.list as MemoryList;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ ref, query = "" }: { ref: string; query?: string }) => ({
      pages: useMemoryPages(),
      remove: useDeleteMemory("semantic", ref),
      patch: usePatchMemory("semantic", ref),
      search: useMemorySearch(query),
      wipe: useMemoryWipeExecute(),
    }),
    { wrapper, initialProps: { ref: "" } as { ref: string; query?: string } },
  );
}

beforeEach(() => {
  backend.calls = [];
  backend.before = null;
  backend.list = buildFullMemoryList(NOW);
});

describe("useMemoryPages", () => {
  it("si entra todo en la primera página, no pide nada más", async () => {
    backend.list = buildMemoryList(NOW);
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    await act(() => result.current.pages.loadMore(["semantic", "episodic"]));
    expect(backend.calls).toEqual(["/v1/memory"]);
    expect(result.current.pages.habitsReady).toBe(true);
  });

  it("dice cuántos hay de verdad y trae los que siguen, de a páginas y sin repetir", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    const total = server().semantic.items.length;
    expect(result.current.pages.data?.semantic.total).toBe(total);
    expect(facts(result.current.pages.data)).toHaveLength(50);

    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(100));
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(total));
    expect(facts(result.current.pages.data)).toEqual(server().semantic.items.map((m) => m.id));
    expect(backend.calls).toEqual([
      "/v1/memory",
      "/v1/memory?layer=semantic&limit=50&offset=50",
      "/v1/memory?layer=semantic&limit=50&offset=100",
    ]);
  });

  it("si se guarda algo entre una página y otra, no repite ni pierde ninguno", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    backend.before = (path) => {
      if (!path.includes("offset=50")) return;
      backend.before = null;
      const [first] = server().semantic.items;
      if (first) {
        server().semantic.items.unshift({
          ...first,
          id: "0193f001-0000-7000-a000-000000000001",
          content: "Recién guardado.",
        });
      }
    };
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() =>
      expect(facts(result.current.pages.data)).toEqual(
        server()
          .semantic.items.slice(0, 100)
          .map((m) => m.id),
      ),
    );
    expect(result.current.pages.data?.semantic.total).toBe(server().semantic.items.length);
  });

  it("si se olvida algo en otro lado entre una página y otra, no se saltea ninguno", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    backend.before = (path) => {
      if (!path.includes("offset=50")) return;
      backend.before = null;
      server().semantic.items.splice(3, 1);
    };
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() =>
      expect(facts(result.current.pages.data)).toEqual(
        server()
          .semantic.items.slice(0, 100)
          .map((m) => m.id),
      ),
    );
  });

  it("olvidar uno de más abajo lo saca enseguida, y los demás siguen", async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(100));
    const gone = facts(result.current.pages.data)[70] ?? "";
    rerender({ ref: gone });
    // La recarga no llega: lo que se ve es lo que dejó el olvido.
    backend.before = () => {
      throw new ApiError(503, "sin red");
    };
    await act(() => result.current.remove.mutateAsync());
    await waitFor(() => expect(facts(result.current.pages.data)).not.toContain(gone));
    expect(facts(result.current.pages.data)).toHaveLength(99);
    expect(result.current.pages.data?.semantic.total).toBe(server().semantic.items.length);
  });

  it("borrar toda la memoria no deja nada de lo que se había traído de más", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(100));
    await act(() =>
      result.current.wipe.mutateAsync({
        expected_semantic: 0,
        expected_episodic: 0,
        expected_procedural: 0,
      }),
    );
    await waitFor(() => expect(facts(result.current.pages.data)).toEqual([]));
    expect(result.current.pages.data?.semantic.total).toBe(0);
  });

  it("borrar toda la memoria la vacía aunque la recarga no llegue", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(100));
    backend.before = () => {
      throw new ApiError(503, "sin red");
    };
    await act(() =>
      result.current.wipe.mutateAsync({
        expected_semantic: 0,
        expected_episodic: 0,
        expected_procedural: 0,
      }),
    );
    await waitFor(() => expect(facts(result.current.pages.data)).toEqual([]));
    expect(result.current.pages.data?.semantic.total).toBe(0);
    expect(result.current.pages.data?.episodic.items).toEqual([]);
    expect(result.current.pages.data?.procedural.items).toEqual([]);
  });

  it("corregir uno no deja el texto anterior en una búsqueda ya hecha", async () => {
    const ref = server().semantic.items[0]?.id ?? "";
    const { result, rerender } = setup();
    rerender({ ref, query: "tesis" });
    await waitFor(() => expect(result.current.search.data?.results[0]?.ref).toBe(ref));
    rerender({ ref, query: "" });
    await act(() => result.current.patch.mutateAsync({ content: "El texto nuevo." }));
    backend.before = () => {
      throw new ApiError(503, "sin red");
    };
    rerender({ ref, query: "tesis" });
    await waitFor(() => expect(result.current.search.isError).toBe(true));
    expect(result.current.search.data).toBeUndefined();
  });

  it("si la página que sigue falla, lo dice, conserva lo que hay y se puede reintentar", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.data).toBeDefined());
    backend.before = () => {
      throw new ApiError(503, "sin red");
    };
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(result.current.pages.restFailed(["semantic"])).toBe(true));
    expect(result.current.pages.restFailed(["episodic"])).toBe(false);
    expect(facts(result.current.pages.data)).toHaveLength(50);
    backend.before = null;
    await act(() => result.current.pages.loadMore(["semantic"]));
    await waitFor(() => expect(facts(result.current.pages.data)).toHaveLength(100));
    expect(result.current.pages.restFailed(["semantic"])).toBe(false);
  });

  it("las costumbres se traen todas solas, y hasta entonces no se da ninguna por perdida", async () => {
    backend.list = buildFullMemoryList(NOW, { facts: 0, habits: 170 });
    // Lo que se decía cuando salió el primer pedido de las que faltan.
    let readyBefore: boolean | null = null;
    const { result } = setup();
    backend.before = (path) => {
      if (path.includes("procedural")) readyBefore ??= result.current.pages.habitsReady;
    };
    await waitFor(() => expect(result.current.pages.habitsReady).toBe(true));
    expect(readyBefore).toBe(false);
    expect(result.current.pages.data?.procedural.items).toHaveLength(176);
    expect(backend.calls.filter((c) => c.includes("semantic"))).toEqual([]);
  });

  it("si las costumbres que faltan no llegan, avisa y no insiste sola", async () => {
    backend.list = buildFullMemoryList(NOW, { facts: 0, habits: 170 });
    backend.before = (path) => {
      if (path.includes("procedural")) throw new ApiError(503, "sin red");
    };
    const { result } = setup();
    await waitFor(() => expect(result.current.pages.habitsFailed).toBe(true));
    const asked = backend.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(backend.calls).toHaveLength(asked);
    expect(result.current.pages.habitsReady).toBe(false);
  });
});
