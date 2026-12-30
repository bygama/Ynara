import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AgendaEvent, Task } from "@ynara/shared-schemas";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { useAboutLaterStore } from "@/features/onboarding/aboutLater";
import { qk } from "@/lib/queryKeys";
import { useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/hoy",
  useRouter: () => ({ push, replace: vi.fn() }),
}));
// Cada búsqueda en la memoria cuesta un embedding: se cuenta cuántas salen.
const get = vi.fn((_path: string) => new Promise<unknown>(() => {}));
vi.mock("@ynara/core/api", () => ({ api: { get: (path: string) => get(path) } }));

const { CommandPalette, PALETTE_DEBOUNCE_MS } = await import("./CommandPalette");
const { eventsRangeAround, PALETTE_EVENTS_AHEAD_DAYS, PALETTE_EVENTS_BACK_DAYS } = await import(
  "./eventsRange"
);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const event: AgendaEvent = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Dentista",
  start_at: "2026-12-14T19:00:00-03:00",
  duration_min: 60,
  mode: null,
  status: "confirmed",
  location: "Av. Corrientes 1234",
};
const task: Task = {
  id: "00000000-0000-4000-8000-000000000002",
  title: "Comprar el regalo de Sofi",
  status: "pending",
  scheduled_at: null,
  duration_min: null,
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  push.mockReset();
  get.mockClear();
  const now = Date.now();
  useChatStore.setState({
    sessions: {
      s1: { id: "s1", mode: "productividad", createdAt: now, updatedAt: now },
    },
    messages: {
      s1: [{ id: "m1", role: "user", text: "¿Qué le regalo a mi hermana?", status: "done" }],
    },
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  useThemeStore.getState().reset();
});

function renderPalette(onClose = vi.fn(), onVoice = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const range = eventsRangeAround(new Date(), PALETTE_EVENTS_BACK_DAYS, PALETTE_EVENTS_AHEAD_DAYS);
  client.setQueryData(qk.agenda.range(range.from, range.to), [event]);
  client.setQueryData(qk.today.tasks(), [task]);
  render(
    <QueryClientProvider client={client}>
      <CommandPalette open onClose={onClose} onVoice={onVoice} />
    </QueryClientProvider>,
  );
  return { onClose, onVoice, input: screen.getByRole("combobox") };
}

const options = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");

describe("CommandPalette", () => {
  it("sin búsqueda ofrece ir a cada sección, acciones y modos, y no busca en la memoria", () => {
    renderPalette();
    const list = options();
    for (const label of ["Hoy", "Chat", "Agenda", "Memoria", "Vos", "Hablar con Ynara"]) {
      expect(list.some((o) => o.startsWith(label))).toBe(true);
    }
    expect(list.some((o) => o.startsWith("Modo Estudio"))).toBe(true);
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining("/v1/memory/search"));
  });

  it("busca en eventos, pendientes y charlas del dispositivo, y ofrece preguntarle a Ynara", () => {
    renderPalette();
    const { input } = { input: screen.getByRole("combobox") };
    fireEvent.change(input, { target: { value: "sofi" } });
    expect(options().some((o) => o.includes("Comprar el regalo de Sofi"))).toBe(true);
    fireEvent.change(input, { target: { value: "dentista" } });
    expect(options().some((o) => o.includes("Dentista"))).toBe(true);
    fireEvent.change(input, { target: { value: "hermana" } });
    expect(options().some((o) => o.includes("¿Qué le regalo a mi hermana?"))).toBe(true);
    expect(options().at(-1)).toBe("Preguntarle a Ynara: «hermana»");
  });

  it("la memoria se busca una sola vez, con la búsqueda asentada", () => {
    renderPalette();
    const input = screen.getByRole("combobox");
    for (const value of ["c", "ca", "caf", "cafe"]) {
      fireEvent.change(input, { target: { value } });
    }
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining("/v1/memory/search"));
    act(() => {
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS + 10);
    });
    const searches = get.mock.calls.filter(([path]) => path.includes("/v1/memory/search"));
    expect(searches).toEqual([["/v1/memory/search?q=cafe"]]);
  });

  it("las flechas mueven la opción activa (aria-activedescendant) y Enter la corre", () => {
    const { onClose, input } = renderPalette();
    const first = input.getAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const second = input.getAttribute("aria-activedescendant");
    expect(second).not.toBe(first);
    expect(document.getElementById(second ?? "")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/chat");
  });

  it("cambia el tema desde la paleta", () => {
    useThemeStore.setState({ theme: "dark" });
    renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "marfil" } });
    fireEvent.click(screen.getByRole("option", { name: /Pasar al tema Marfil/ }));
    expect(useThemeStore.getState().theme).toBe("light");
  });

  it("«Hablar con Ynara» abre la voz", () => {
    const { onVoice } = renderPalette();
    fireEvent.click(screen.getByRole("option", { name: /Hablar con Ynara/ }));
    expect(onVoice).toHaveBeenCalledTimes(1);
  });

  it("agrupa las opciones (role=group con su título) y avisa cuando no hay nada", () => {
    renderPalette();
    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby"))).not.toContain(null);
    expect(screen.getByRole("group", { name: "Ir a" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "z" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("Sin resultados.");
  });

  it("un recuerdo lleva a Memoria con su hoja (/memoria?recuerdo=&capa=)", async () => {
    get.mockImplementation((path: string) =>
      path.includes("/v1/memory/search")
        ? Promise.resolve({
            query: "cafe",
            total: 1,
            results: [
              {
                layer: "semantic",
                ref: "r-1",
                snippet: "Le gusta el café",
                score: 0.9,
                occurred_at: null,
              },
            ],
          })
        : new Promise(() => {}),
    );
    renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "cafe" } });
    // Durante el debounce no hay resultados de memoria.
    expect(screen.queryByRole("option", { name: /Le gusta el café/ })).not.toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS + 10);
    });
    const hit = await screen.findByRole("option", { name: /Le gusta el café/ });
    fireEvent.click(hit);
    expect(push).toHaveBeenCalledWith("/memoria?recuerdo=r-1&capa=semantic");
    get.mockImplementation(() => new Promise(() => {}));
  });

  it("el texto de un momento sensible no se muestra; el del resto, al saber que no lo es", async () => {
    const moment = (id: string, summary: string, is_sensitive: boolean) => ({
      id,
      summary,
      is_sensitive,
      user_id: "00000000-0000-4000-8000-0000000000f1",
      session_id: "00000000-0000-4000-8000-0000000000f2",
      retention_days: 90,
      occurred_at: "2026-12-01T12:00:00Z",
      topics: {},
      created_at: "2026-12-01T12:00:00Z",
      updated_at: "2026-12-01T12:00:00Z",
    });
    const one = "00000000-0000-4000-8000-00000000000a";
    const two = "00000000-0000-4000-8000-00000000000b";
    const broken = "00000000-0000-4000-8000-00000000000c";
    get.mockImplementation((path: string) => {
      if (path.includes("/v1/memory/search")) {
        const results = [
          [one, "Charlaron de la terapia"],
          [two, "Charlaron del viaje"],
          [broken, "Charlaron de algo más"],
        ].map(([ref, snippet]) => ({
          layer: "episodic",
          ref,
          snippet,
          score: 1,
          occurred_at: "2026-12-01T12:00:00Z",
        }));
        return Promise.resolve({ query: "charlaron", total: 3, results });
      }
      if (path.endsWith(one)) return Promise.resolve(moment(one, "Charlaron de la terapia", true));
      if (path.endsWith(two)) return Promise.resolve(moment(two, "Charlaron del viaje", false));
      if (path.endsWith(broken)) return Promise.reject(new Error("red"));
      return new Promise(() => {});
    });
    renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "charlaron" } });
    await act(async () => {
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS + 10);
    });
    expect(await screen.findByRole("option", { name: /Charlaron del viaje/ })).toBeInTheDocument();
    expect(
      await screen.findByRole("option", { name: /^Un momento · Sensible\s*1 de diciembre$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /^Un momento\s*1 de diciembre$/ }),
    ).toBeInTheDocument();
    expect(options().join()).not.toMatch(/terapia|algo más/);
    get.mockImplementation(() => new Promise(() => {}));
  });

  it("pide los eventos con un rango (el mes pasado y los próximos tres), no la lista sin rango", () => {
    renderPalette();
    const range = eventsRangeAround(
      new Date(),
      PALETTE_EVENTS_BACK_DAYS,
      PALETTE_EVENTS_AHEAD_DAYS,
    );
    const day = (iso: string) => Date.parse(iso.slice(0, 10));
    expect((day(range.to) - day(range.from)) / 86_400_000).toBe(
      PALETTE_EVENTS_BACK_DAYS + PALETTE_EVENTS_AHEAD_DAYS,
    );
    expect(range.from.slice(11, 19)).toBe("00:00:00");
  });

  it("eventos y pendientes llevan a su pantalla con el parámetro del ítem", () => {
    renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "dentista" } });
    fireEvent.click(screen.getByRole("option", { name: /Dentista/ }));
    expect(push).toHaveBeenCalledWith(`/agenda?evento=${event.id}`);
  });

  it("ofrece «Contame de vos» solo a la cuenta que lo tiene pendiente", () => {
    useUserStore.setState({ userId: "u1" });
    useAboutLaterStore.setState({ pending: ["u2"] });
    renderPalette();
    expect(screen.queryByRole("option", { name: /Contame de vos/ })).toBeNull();
    act(() => useAboutLaterStore.setState({ pending: ["u1", "u2"] }));
    fireEvent.click(screen.getByRole("option", { name: /Contame de vos/ }));
    expect(push).toHaveBeenCalledWith("/tu/contame");
    useAboutLaterStore.setState({ pending: [] });
    useUserStore.getState().reset();
  });
});
