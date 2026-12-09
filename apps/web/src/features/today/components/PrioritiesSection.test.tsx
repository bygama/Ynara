import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureApi } from "@ynara/core/api";
import type { Task } from "@ynara/shared-schemas";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_WINDOW_MS } from "../useUndoableDelete";
import { PrioritiesSection } from "./PrioritiesSection";

/**
 * Borrar una prioridad desde Hoy, contra el cliente HTTP real con un `fetch`
 * stubbeado (la frontera es la red, como en `accountExport.test.tsx`). El
 * `DELETE` espera el plazo del «Deshacer»: los timers son falsos pero avanzan
 * solos, así `waitFor` sigue andando.
 */

// El día vacío es otra composición (con chat y modo): acá solo importa que aparece.
vi.mock("./HoyEmptyState", () => ({
  HoyEmptyState: () => <p>Día despejado</p>,
}));

const NOW = new Date(2026, 4, 7, 10, 0);
const pan: Task = {
  id: "0193c001-0000-4000-8000-000000000002",
  title: "Comprar pan",
  status: "pending",
  scheduled_at: new Date(2026, 4, 7, 14, 0).toISOString(),
  duration_min: null,
};
const luz: Task = { ...pan, id: "0193c001-0000-4000-8000-000000000003", title: "Pagar la luz" };
const sal: Task = { ...pan, id: "0193c001-0000-4000-8000-000000000004", title: "Comprar sal" };

type Call = { method: string; url: string; keepalive?: boolean };

/**
 * `deleteStatus` es el status de cada `DELETE`; como función recibe el id de
 * la tarea y puede devolver una promesa, para tener un borrado en vuelo.
 */
function stubApi(
  tasks: Task[],
  deleteStatus: number | ((id: string) => number | Promise<number>) = 204,
) {
  const calls: Call[] = [];
  const deleted = new Set<string>();
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, keepalive: init?.keepalive });
    if (method === "DELETE") {
      const id = url.split("/").at(-1) ?? "";
      const status = typeof deleteStatus === "number" ? deleteStatus : await deleteStatus(id);
      if (status !== 204) {
        return new Response(JSON.stringify({ detail: "boom" }), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      }
      deleted.add(id);
      return new Response(null, { status: 204 });
    }
    const items = tasks.filter((t) => !deleted.has(t.id));
    return new Response(JSON.stringify({ items, total: items.length }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  configureApi({ baseUrl: "http://api.test", getToken: () => null, fetchImpl });
  return calls;
}

const deletes = (calls: Call[]) => calls.filter((c) => c.method === "DELETE").map((c) => c.url);
const url = (task: Task) => `http://api.test/v1/tasks/${task.id}`;

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PrioritiesSection now={NOW} />
    </QueryClientProvider>,
  );
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function borrar(task: Task) {
  const u = user();
  await u.click(await screen.findByRole("button", { name: `Opciones de «${task.title}»` }));
  const sheet = screen.getByRole("dialog", { name: task.title });
  await u.click(within(sheet).getByRole("button", { name: "Borrar" }));
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

// jsdom no implementa showModal/close del <dialog> (Sheet).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  configureApi({
    baseUrl: "http://localhost:8080",
    getToken: () => null,
    fetchImpl: (input, init) => fetch(input, init),
  });
});

describe("PrioritiesSection: borrar una prioridad", () => {
  it("la saca al instante, ofrece «Deshacer» en el aviso y borra recién al vencer el plazo", async () => {
    const calls = stubApi([pan]);
    renderSection();

    await borrar(pan);

    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Borraste «Comprar pan».");
    await waitFor(() => expect(screen.getByRole("button", { name: "Deshacer" })).toHaveFocus());
    expect(deletes(calls)).toEqual([]);

    wait(UNDO_WINDOW_MS);

    await waitFor(() => expect(deletes(calls)).toEqual([url(pan)]));
    expect(await screen.findByText("Día despejado")).toBeInTheDocument();
  });

  it("al borrar una segunda tarea con el aviso arriba, el aviso pasa a nombrar la segunda", async () => {
    stubApi([pan, luz]);
    renderSection();

    await borrar(pan);
    expect(screen.getByRole("status")).toHaveTextContent("Borraste «Comprar pan».");
    await borrar(luz);

    expect(screen.getByRole("status")).toHaveTextContent("Borraste «Pagar la luz».");
    expect(screen.getByRole("status")).not.toHaveTextContent("Comprar pan");
  });

  it("un título largo se recorta con puntos suspensivos pero el texto completo queda para lectores", async () => {
    const largo: Task = {
      ...pan,
      title: "Llamar al contador para revisar la declaración anual de ganancias",
    };
    stubApi([largo]);
    renderSection();

    await borrar(largo);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(`Borraste «${largo.title}».`);
    expect(within(status).getByText(largo.title)).toHaveClass("truncate");
  });

  it("«Deshacer» la devuelve, con el foco en sus opciones, y no la borra", async () => {
    const calls = stubApi([pan]);
    renderSection();

    await borrar(pan);
    await user().click(screen.getByRole("button", { name: "Deshacer" }));
    wait(UNDO_WINDOW_MS);

    const options = screen.getByRole("button", { name: "Opciones de «Comprar pan»" });
    await waitFor(() => expect(options).toHaveFocus());
    // Vuelve en su lugar, sin la entrada escalonada de la primera carga.
    expect(screen.getByRole("listitem")).not.toHaveClass("anim-stagger-up");
    expect(screen.getByRole("checkbox", { name: 'Marcar "Comprar pan" como hecha' })).toBeVisible();
    expect(deletes(calls)).toEqual([]);
  });

  it("«Deshacer» con más tareas en la lista también deja el foco en sus opciones", async () => {
    stubApi([pan, luz]);
    renderSection();

    await borrar(pan);
    await waitFor(() => expect(screen.getByRole("button", { name: "Deshacer" })).toHaveFocus());
    await user().click(screen.getByRole("button", { name: "Deshacer" }));
    wait(50);

    const options = screen.getByRole("button", { name: "Opciones de «Comprar pan»" });
    await waitFor(() => expect(options).toHaveFocus());
    wait(50);
    expect(options).toHaveFocus();
  });

  it("el aviso sale con su animación aunque la lista pase de vacía a tener tareas", async () => {
    stubApi([pan]);
    renderSection();

    await borrar(pan);
    await user().click(screen.getByRole("button", { name: "Deshacer" }));

    // La lista volvió, y el aviso es el mismo: no se remonta ni desaparece de golpe.
    expect(screen.getByRole("listitem")).toHaveTextContent("Comprar pan");
    expect(screen.getByRole("status")).toHaveClass("anim-toast-out");
  });

  it("borrar otra con el plazo abierto confirma la anterior", async () => {
    const calls = stubApi([pan, luz]);
    renderSection();

    await borrar(pan);
    await borrar(luz);

    await waitFor(() => expect(deletes(calls)).toEqual([url(pan)]));
    wait(UNDO_WINDOW_MS);
    await waitFor(() => expect(deletes(calls)).toEqual([url(pan), url(luz)]));
  });

  it("si el aviso se va con el foco, el foco pasa al título de la sección", async () => {
    stubApi([pan, luz]);
    renderSection();

    await borrar(pan);
    await waitFor(() => expect(screen.getByRole("button", { name: "Deshacer" })).toHaveFocus());
    wait(UNDO_WINDOW_MS);

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Prioridades del día" })).toHaveFocus(),
    );
  });

  it("si el borrado falla, la tarea vuelve y lo dice", async () => {
    stubApi([pan], 500);
    renderSection();

    await borrar(pan);
    wait(UNDO_WINDOW_MS);

    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo borrar la tarea.");
    expect(await screen.findByText("Comprar pan")).toBeInTheDocument();
  });

  it("el error de un borrado espera a que se vaya el aviso de «Deshacer»", async () => {
    stubApi([pan, luz], 500);
    renderSection();

    await borrar(pan);
    await borrar(luz);

    expect(await screen.findByText("Comprar pan")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Deshacer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo borrar la tarea.");
  });

  it("si falla un borrado en vuelo mientras sale otro, la tarea vuelve y lo dice", async () => {
    let failPan: (status: number) => void = () => {};
    const panHeld = new Promise<number>((resolve) => {
      failPan = resolve;
    });
    const calls = stubApi([pan, luz, sal], (id) => (id === pan.id ? panHeld : 204));
    renderSection();

    await borrar(pan);
    await borrar(luz);
    await borrar(sal);
    // El de «Comprar pan» sigue en vuelo cuando sale el de «Pagar la luz».
    await waitFor(() => expect(deletes(calls)).toEqual([url(pan), url(luz)]));
    failPan(500);
    wait(UNDO_WINDOW_MS);

    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo borrar la tarea.");
    expect(await screen.findByText("Comprar pan")).toBeInTheDocument();
  });

  it("cerrar o recargar la pestaña con el plazo abierto la borra, con un request que sobrevive", async () => {
    const calls = stubApi([pan]);
    renderSection();

    await borrar(pan);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    await waitFor(() => expect(deletes(calls)).toEqual([url(pan)]));
    expect(calls.find((c) => c.method === "DELETE")?.keepalive).toBe(true);
  });

  it("ocultar la pestaña con el plazo abierto la borra y se lleva el aviso", async () => {
    const calls = stubApi([pan, luz]);
    renderSection();
    const visibility = vi.spyOn(document, "visibilityState", "get");

    await borrar(pan);
    visibility.mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(deletes(calls)).toEqual([url(pan)]));
    // Al volver, no queda un «Deshacer» que ya no puede deshacer.
    visibility.mockReturnValue("visible");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Deshacer" })).not.toBeInTheDocument(),
    );
  });

  it("salir de Hoy con el plazo abierto la borra igual", async () => {
    const calls = stubApi([pan]);
    const { unmount } = renderSection();

    await borrar(pan);
    unmount();

    await waitFor(() => expect(deletes(calls)).toEqual([url(pan)]));
  });
});
