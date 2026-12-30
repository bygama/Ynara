import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import type { MemoryList } from "@ynara/shared-schemas";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameSlotsContext } from "@/components/frame/FrameContext";
import { ToastProvider } from "@/components/kit/ToastStack";
import type { MemNode } from "../net";
import { FEW_MEMORIES, isFewMemories } from "./MemoryStarters";

// ── Mocks: la URL, la lista, el detalle y las mutations ─────────────────────
const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const nodesQuery = vi.hoisted(() => ({
  data: undefined as MemoryList | undefined,
  isPending: false,
  isError: false,
  isSuccess: true,
  refetch: vi.fn(),
  habitsReady: true,
  habitsFailed: false,
  loadMore: vi.fn(async (_layers: readonly string[]) => {}),
  failed: false,
  restFailed: () => nodesQuery.failed,
}));
/** Lo que encuentra el backend entre lo que no se trajo, y lo que se le pidió. */
const farther = vi.hoisted(() => ({
  asked: [] as string[],
  search: {
    data: undefined as { results: unknown[] } | undefined,
    isFetching: false,
    isError: false,
    isPlaceholderData: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  items: {} as Record<string, unknown>,
}));

const me = vi.hoisted(() => ({ paused: false }));
vi.mock("@/features/profile/api", () => ({
  useMe: () => ({ data: { preferences: { memory_paused: me.paused } } }),
}));

const lookup = vi.hoisted(() => ({
  data: undefined as unknown,
  isError: false,
  refetch: vi.fn(),
  calls: [] as { target: unknown; enabled: boolean }[],
}));
const patch = vi.hoisted(() => ({
  mutateAsync: vi.fn(async () => ({})),
  reset: vi.fn(),
  isPending: false,
  isError: false,
}));
const remove = vi.hoisted(() => ({
  mutateAsync: vi.fn(async () => {}),
  isPending: false,
  isSuccess: false,
  refs: [] as string[],
}));
vi.mock("../api", () => ({
  SEARCH_MIN_LENGTH: 2,
  useMemoryPages: () => nodesQuery,
  useMemorySearch: (query: string) => {
    farther.asked.push(query);
    return farther.search;
  },
  useMemoryHits: (hits: readonly { layer: string; ref: string }[]) => ({
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    found: hits.map((h) => ({ layer: h.layer, item: farther.items[h.ref] })),
  }),
  useMemoryRef: (target: unknown, options?: { enabled?: boolean }) => {
    lookup.calls.push({ target, enabled: options?.enabled ?? true });
    return lookup;
  },
  usePatchMemory: () => patch,
  useDeleteMemory: (_layer: string, ref: string) => {
    remove.refs.push(ref);
    return remove;
  },
}));

const startChat = vi.hoisted(() => vi.fn());
vi.mock("@/features/chat/useStartChat", () => ({ useStartChat: () => startChat }));

import { MemoriaView } from "./MemoriaView";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const USER = "00000000-0000-4000-8000-000000000000";
const SESSION = "00000000-0000-4000-8000-0000000000a1";
const FACT_ID = "00000000-0000-4000-8000-000000000001";
const MOMENT_ID = "00000000-0000-4000-8000-000000000002";
const HABIT_ID = "00000000-0000-4000-8000-000000000003";
const HABIT_KEY = "foco_horario";
const NOW = new Date().toISOString();
const EARLIER = new Date(Date.now() - 60_000).toISOString();
const EARLIEST = new Date(Date.now() - 120_000).toISOString();

const FACT: MemNode = {
  key: `semantic:${FACT_ID}`,
  layer: "semantic",
  id: FACT_ID,
  ref: FACT_ID,
  text: "Arrancás la tesis por el capítulo 3.",
  date: NOW,
  sessionId: SESSION,
  sensitive: false,
  retentionDays: null,
  editable: "Arrancás la tesis por el capítulo 3.",
};
const MOMENT: MemNode = {
  key: `episodic:${MOMENT_ID}`,
  layer: "episodic",
  id: MOMENT_ID,
  ref: MOMENT_ID,
  text: "Charlaste de cómo venís durmiendo.",
  date: EARLIER,
  sessionId: SESSION,
  sensitive: true,
  retentionDays: 30,
  editable: null,
};
/** El nombre de su punto en la red: qué es y cuándo, sin su texto. */
const SECRET_DOT = /^Momento · .+ · Sensible$/;
const HABIT: MemNode = {
  key: `procedural:${HABIT_ID}`,
  layer: "procedural",
  id: HABIT_ID,
  ref: HABIT_KEY,
  text: "Foco horario: mañana",
  date: EARLIEST,
  sessionId: null,
  sensitive: false,
  retentionDays: null,
  editable: null,
};

const FACT_OUT = {
  id: FACT_ID,
  user_id: USER,
  content: FACT.text,
  importance: 50,
  source_session_id: SESSION,
  created_at: NOW,
  updated_at: NOW,
};
const MOMENT_OUT = {
  id: MOMENT_ID,
  user_id: USER,
  session_id: SESSION,
  summary: MOMENT.text,
  is_sensitive: true,
  retention_days: 30,
  occurred_at: EARLIER,
  topics: {},
  created_at: EARLIER,
  updated_at: EARLIER,
};

const HABIT_OUT = {
  id: HABIT_ID,
  user_id: USER,
  key: HABIT_KEY,
  value: { franja: "mañana" },
  confidence: 0.8,
  last_reinforced_at: EARLIEST,
  stale: false,
  created_at: EARLIEST,
  updated_at: EARLIEST,
};

/** La lista cruda de `GET /v1/memory` con los recuerdos que se pidan. */
function listOf(nodes: MemNode[]): MemoryList {
  const has = (n: MemNode) => nodes.some((x) => x.key === n.key);
  const semantic = has(FACT) ? [FACT_OUT] : [];
  const episodic = has(MOMENT) ? [MOMENT_OUT] : [];
  const procedural = has(HABIT) ? [HABIT_OUT] : [];
  return {
    semantic: { items: semantic, total: semantic.length },
    episodic: { items: episodic, total: episodic.length },
    procedural: { items: procedural, total: procedural.length },
  };
}

/** Las filas de la lista (sin los botones de alrededor). */
const rowsIn = (list: HTMLElement) =>
  within(list)
    .queryAllByRole("listitem")
    .map((li) => within(li).getByRole("button"));

let replaceState: ReturnType<typeof vi.spyOn>;

const tree = () => (
  <ToastProvider>
    <MemoriaView />
  </ToastProvider>
);
const renderView = () => render(tree());

/** Con la columna derecha del marco: un hueco donde `FrameSlot` dibuja el abanico. */
function renderWithFan() {
  const fan = document.createElement("div");
  document.body.append(fan);
  render(
    <FrameSlotsContext.Provider
      value={{ targets: { corner: null, stack: null, fan }, claim: () => () => {} }}
    >
      <ToastProvider>
        <MemoriaView />
      </ToastProvider>
    </FrameSlotsContext.Provider>,
  );
  return fan;
}

beforeEach(() => {
  startChat.mockReset();
  me.paused = false;
  nav.search = "";
  nodesQuery.data = listOf([FACT, MOMENT, HABIT]);
  nodesQuery.isPending = false;
  nodesQuery.isError = false;
  nodesQuery.isSuccess = true;
  nodesQuery.habitsReady = true;
  nodesQuery.habitsFailed = false;
  nodesQuery.failed = false;
  nodesQuery.loadMore.mockReset();
  farther.asked = [];
  farther.search.data = undefined;
  farther.search.isError = false;
  farther.search.error = null;
  farther.items = {};
  lookup.data = undefined;
  lookup.isError = false;
  lookup.calls = [];
  patch.isError = false;
  patch.mutateAsync.mockClear();
  remove.mutateAsync.mockReset();
  remove.mutateAsync.mockResolvedValue(undefined);
  remove.isPending = false;
  remove.isSuccess = false;
  remove.refs = [];
  replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MemoriaView — diseño nuevo", () => {
  it("cuenta nueva: la tarjeta de Temas dice que todavía no hay, no queda en blanco", () => {
    nodesQuery.data = listOf([]);
    const fan = renderWithFan();
    expect(within(fan).getByText("Sin temas todavía")).toBeInTheDocument();
    expect(within(fan).getByText("Los armo con lo que me cuentes.")).toBeInTheDocument();
  });

  describe("las cartas de Temas", () => {
    const study = (n: number) => ({
      ...FACT_OUT,
      id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
    });

    it("lo sensible no arma un tema", () => {
      const list = listOf([]);
      const summary = "Hablaron de la ansiedad de esta semana.";
      list.episodic = {
        items: [
          { ...MOMENT_OUT, summary },
          { ...MOMENT_OUT, id: OLD_MOMENT_ID, summary },
        ],
        total: 2,
      };
      nodesQuery.data = list;
      expect(renderWithFan()).not.toHaveTextContent("Cómo estás");
    });

    it("cuentan todo lo que se trajo, no solo lo que dibuja la red", () => {
      const list = listOf([]);
      list.semantic = { items: Array.from({ length: 70 }, (_, i) => study(i)), total: 70 };
      nodesQuery.data = list;
      expect(renderWithFan()).toHaveTextContent("70 recuerdos");
    });

    it("mientras falten recuerdos, van sin número", () => {
      const list = listOf([]);
      list.semantic = { items: [study(1), study(2)], total: 81 };
      nodesQuery.data = list;
      const fan = renderWithFan();
      expect(within(fan).getByText("Estudio")).toBeInTheDocument();
      expect(fan).not.toHaveTextContent(/\d+ recuerdo/);
    });
  });

  it("la pila trae lo más reciente salvo lo que ya está en la tarjeta", async () => {
    const stack = document.createElement("div");
    document.body.append(stack);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner: null, stack, fan: null }, claim: () => () => {} }}
      >
        <ToastProvider>
          <MemoriaView />
        </ToastProvider>
      </FrameSlotsContext.Provider>,
    );
    const quote = () => document.querySelector(".y-mem-quote")?.textContent ?? "";
    const elected = quote();
    expect(elected).not.toBe("");
    // Ni el elegido ni sus vinculados (los dos están en la tarjeta).
    const inCard = document.querySelector(".y-mem-card")?.textContent ?? "";
    const titles = () =>
      [...stack.querySelectorAll(".y-scard-title")].map((t) => t.textContent ?? "");
    expect(titles().length).toBeGreaterThan(0);
    // El momento sensible no va entre los vinculados: está en la pila, rotulado.
    expect(titles()).toContain(MOMENT.text);
    expect(stack).toHaveTextContent("Sensible");
    for (const title of titles()) expect(inCard).not.toContain(title);
    // Abrir una carta muestra su hoja sin cambiar el elegido: la carta sigue en la pila.
    const before = titles();
    await userEvent.click(within(stack).getAllByRole("button")[0] as HTMLElement);
    expect(replaceState).toHaveBeenCalled();
    expect(quote()).toBe(elected);
    expect(titles()).toEqual(before);
    stack.remove();
  });

  it("con un solo recuerdo la pila no aparece (sería el mismo de la tarjeta)", () => {
    nodesQuery.data = listOf([FACT]);
    const stack = document.createElement("div");
    document.body.append(stack);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner: null, stack, fan: null }, claim: () => () => {} }}
      >
        <ToastProvider>
          <MemoriaView />
        </ToastProvider>
      </FrameSlotsContext.Provider>,
    );
    expect(stack).toBeEmptyDOMElement();
    stack.remove();
  });

  it("mientras llegan los recuerdos, la tarjeta de Temas no dice que no hay", () => {
    nodesQuery.isPending = true;
    nodesQuery.isSuccess = false;
    const fan = renderWithFan();
    expect(within(fan).getByText("Temas")).toBeInTheDocument();
    expect(within(fan).queryByText("Sin temas todavía")).not.toBeInTheDocument();
  });

  it("cuenta nueva: un vacío que invita a contarle algo concreto, en Productividad", async () => {
    nodesQuery.data = listOf([]);
    renderView();
    expect(screen.getByRole("heading", { name: "Lo que recuerdo de vos" })).toBeInTheDocument();
    expect(screen.getByText("Todavía no hay nada acá.")).toBeInTheDocument();
    // Guardan Productividad y Memoria: no se promete que aprende en otro modo.
    expect(
      screen.getByText(/Lo que me contás en Productividad o en Memoria lo voy guardando/),
    ).toBeVisible();
    const group = screen.getByRole("group", { name: "Para arrancar, contame:" });
    const starters = within(group).getAllByRole("button");
    expect(starters.map((b) => b.textContent)).toEqual([
      "Cumplo años el…",
      "Mi hermana se llama…",
      "Me gusta que me hables…",
    ]);
    expect(starters[0]).toHaveAccessibleDescription(
      "Abre una charla con esto escrito, para que lo completes.",
    );
    // Abre la charla en Productividad, fija, con el comienzo escrito (y su espacio), sin mandarlo.
    await userEvent.click(starters[0] as HTMLElement);
    expect(startChat).toHaveBeenCalledWith("productividad", "Cumplo años el ", { pinned: true });
  });

  it("en pausa, el vacío lo dice y no invita a contar nada", () => {
    me.paused = true;
    nodesQuery.data = listOf([]);
    renderView();
    // La pausa se dice una vez (arriba del título), no también en el vacío.
    expect(screen.getAllByText(/pausa/i)).toHaveLength(1);
    expect(screen.queryByRole("group", { name: /contame/ })).not.toBeInTheDocument();
  });

  it("casi vacía: debajo de la lista, y fuera de ella, invita a contar más; con más recuerdos, no", () => {
    nodesQuery.data = listOf([FACT]);
    const { unmount } = renderView();
    const group = screen.getByRole("group", { name: "Para que te conozca más, contame:" });
    const all = screen.getByRole("region", { name: "Todos tus recuerdos" });
    expect(all).not.toContainElement(group);
    unmount();
    const many = Array.from({ length: FEW_MEMORIES }, (_, i) => ({
      ...FACT_OUT,
      id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`,
    }));
    nodesQuery.data = {
      semantic: { items: many, total: many.length },
      episodic: { items: [], total: 0 },
      procedural: { items: [], total: 0 },
    };
    renderView();
    expect(screen.queryByRole("group", { name: /contame/ })).not.toBeInTheDocument();
  });

  it("casi vacía y buscando: la invitación no tapa el «No encontré nada»", async () => {
    nodesQuery.data = listOf([FACT]);
    renderView();
    await userEvent.type(screen.getByRole("searchbox", { name: "Buscar un recuerdo" }), "zzz");
    expect(screen.getByText("No encontré nada con eso.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /contame/ })).not.toBeInTheDocument();
  });

  it("sin conexión: lo dice y deja reintentar", async () => {
    nodesQuery.data = undefined;
    nodesQuery.isError = true;
    nodesQuery.isSuccess = false;
    renderView();
    expect(screen.getByText("No pude traer tus recuerdos.").closest("[role=alert]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(nodesQuery.refetch).toHaveBeenCalled();
  });

  it("la red y la lista: tocar un recuerdo abre su hoja sin ir al servidor", async () => {
    renderView();
    expect(screen.getByRole("group", { name: /Red de recuerdos/ })).toBeInTheDocument();
    const list = screen.getByRole("region", { name: "Todos tus recuerdos" });
    expect(rowsIn(list)).toHaveLength(3);
    // Lo sensible se rotula también en la lista.
    expect(within(list).getByText(/Momento · .* · Sensible/)).toBeInTheDocument();
    await userEvent.click(within(list).getByRole("button", { name: /capítulo 3/ }));
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      `/memoria?recuerdo=${FACT_ID}&capa=semantic`,
    );
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("una costumbre va a la URL con su UUID, nunca con su `key`", async () => {
    renderView();
    await userEvent.click(
      within(screen.getByRole("region", { name: "Todos tus recuerdos" })).getByRole("button", {
        name: /Foco horario/,
      }),
    );
    const url = String(replaceState.mock.calls.at(-1)?.[2]);
    expect(url).toBe(`/memoria?recuerdo=${HABIT_ID}&capa=procedural`);
    expect(url).not.toContain(HABIT_KEY);
  });

  it("la hoja de una costumbre pide a la API con la `key`, que sale de la lista", () => {
    nav.search = `recuerdo=${HABIT_ID}&capa=procedural`;
    renderView();
    expect(lookup.calls.at(-1)?.target).toEqual({ layer: "procedural", ref: HABIT_KEY });
  });

  it("un enlace viejo con la `key` de una costumbre abre igual y pasa la URL al UUID", () => {
    nav.search = `recuerdo=${HABIT_KEY}&capa=procedural`;
    renderView();
    expect(screen.getByRole("dialog", { name: "Recuerdo" })).toBeInTheDocument();
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      `/memoria?recuerdo=${HABIT_ID}&capa=procedural`,
    );
  });

  it("una costumbre que ya no está en la lista: «Ya no está», sin pedir nada", () => {
    nav.search = "recuerdo=00000000-0000-4000-8000-0000000000ff&capa=procedural";
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText("Ya no está")).toBeInTheDocument();
    expect(lookup.calls.at(-1)?.target).toBeNull();
  });

  it("los filtros dejan solo una capa", async () => {
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: "Momentos" }));
    const list = screen.getByRole("region", { name: "Todos tus recuerdos" });
    expect(rowsIn(list)).toHaveLength(1);
    expect(within(list).getByRole("button", { name: /durmiendo/ })).toBeInTheDocument();
  });

  it("hay un solo buscador y va en la barra de la red, con su nombre", () => {
    renderView();
    const search = screen.getByRole("searchbox", { name: "Buscar un recuerdo" });
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    // Junto a los controles de la vista, no debajo de la lista.
    const bar = screen.getByRole("group", { name: "Vista de la red" }).parentElement;
    expect(bar).toContainElement(search);
  });

  it("el buscador no distingue tildes y avisa si no hay nada", async () => {
    renderView();
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "capitulo");
    expect(rowsIn(screen.getByRole("region", { name: "Todos tus recuerdos" }))).toHaveLength(1);
    await userEvent.clear(search);
    await userEvent.type(search, "zzz");
    expect(screen.getByText("No encontré nada con eso.")).toBeInTheDocument();
    // Lo dice también la cuenta, que se anuncia; y se sale tocando.
    expect(screen.getByText("0 coinciden")).toHaveAttribute("role", "status");
    await userEvent.click(screen.getByRole("button", { name: "Ver todos" }));
    expect(search).toHaveValue("");
    expect(screen.getByText("3 recuerdos")).toHaveFocus();
  });

  it("buscar también baja en la red lo que no coincide; Enter elige el primero", async () => {
    renderView();
    const net = screen.getByRole("group", { name: /Red de recuerdos/ });
    const fact = within(net).getByRole("button", { name: FACT.text });
    const moment = within(net).getByRole("button", { name: SECRET_DOT });
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "durmiendo");
    // La red no se reordena: lo que no coincide baja, lo que coincide queda pleno.
    expect(fact).toHaveClass("is-dim");
    expect(moment).not.toHaveClass("is-dim");
    expect(fact).not.toHaveClass("is-off");
    await userEvent.keyboard("{Enter}");
    expect(moment).toHaveAttribute("aria-current", "true");
    // El buscador conserva el foco.
    expect(search).toHaveFocus();
    await userEvent.clear(search);
    expect(fact).not.toHaveClass("is-dim");
  });

  it("la red es una sola parada de Tab y se recorre con las flechas", async () => {
    renderView();
    const net = screen.getByRole("group", { name: /Red de recuerdos/ });
    const nodes = within(net).getAllByRole("button");
    // Una sola parada: el elegido (el más nuevo).
    expect(nodes.filter((n) => n.getAttribute("tabindex") === "0")).toHaveLength(1);
    const first = within(net).getByRole("button", { name: FACT.text });
    expect(first).toHaveAttribute("aria-current", "true");
    first.focus();
    await userEvent.keyboard("{ArrowRight}");
    const second = within(net).getByRole("button", { name: SECRET_DOT });
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("tabindex", "0");
    await userEvent.keyboard("{End}");
    expect(within(net).getByRole("button", { name: HABIT.text })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(first).toHaveFocus();
  });

  it("Enter y Espacio en un punto abren su hoja", async () => {
    renderView();
    const net = screen.getByRole("group", { name: /Red de recuerdos/ });
    within(net).getByRole("button", { name: FACT.text }).focus();
    await userEvent.keyboard("{Enter}");
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/memoria?recuerdo=${FACT_ID}&capa=semantic`,
    );
    replaceState.mockClear();
    within(net).getByRole("button", { name: SECRET_DOT }).focus();
    await userEvent.keyboard(" ");
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/memoria?recuerdo=${MOMENT_ID}&capa=episodic`,
    );
  });

  it("hoja de un hecho: «Corregir» y no se guarda vacío", async () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText(FACT.text)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole("button", { name: "Corregir" }));
    const area = within(sheet).getByRole("textbox", { name: "Texto del recuerdo" });
    fireEvent.change(area, { target: { value: "   " } });
    await userEvent.click(within(sheet).getByRole("button", { name: "Guardar" }));
    expect(within(sheet).getByText(/Escribí algo para guardarlo/)).toHaveAttribute("role", "alert");
    expect(area).toHaveAttribute("aria-invalid", "true");
    expect(patch.mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(area, { target: { value: "Arrancás por el capítulo 2." } });
    await userEvent.click(within(sheet).getByRole("button", { name: "Guardar" }));
    expect(patch.mutateAsync).toHaveBeenCalledWith({ content: "Arrancás por el capítulo 2." });
  });

  it("hoja de un hecho: sus vecinos, menos los sensibles, y se pasa de uno a otro", async () => {
    nodesQuery.data = listOf([FACT, MOMENT]);
    const other = { ...FACT_OUT, id: HABIT_ID, content: "Rendís el parcial el jueves." };
    nodesQuery.data.semantic.items.push(other);
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    // El momento salió de la misma charla, pero es sensible: no aparece.
    expect(within(sheet).queryByText(MOMENT.text)).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole("button", { name: /Rendís el parcial/ }));
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/memoria?recuerdo=${HABIT_ID}&capa=semantic`,
    );
  });

  it("hoja de una costumbre: qué tan presente está, sin porcentaje, y se corrige su dato", async () => {
    nav.search = `recuerdo=${HABIT_ID}&capa=procedural`;
    lookup.data = { status: "found", item: HABIT_OUT };
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText(HABIT.text)).toBeInTheDocument();
    expect(within(sheet).getByText("La tengo bien presente.")).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent("%");
    await userEvent.click(within(sheet).getByRole("button", { name: "Corregir" }));
    const area = within(sheet).getByRole("textbox", { name: "Foco horario" });
    expect(area).toHaveValue("mañana");
    fireEvent.change(area, { target: { value: "tarde" } });
    await userEvent.click(within(sheet).getByRole("button", { name: "Guardar" }));
    expect(patch.mutateAsync).toHaveBeenCalledWith({ value: { franja: "tarde" } });
  });

  it("hoja de un momento sensible: rotulado, sin «Corregir»", () => {
    nav.search = `recuerdo=${MOMENT_ID}&capa=episodic`;
    lookup.data = { status: "found", item: MOMENT_OUT };
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText("Momento · Sensible")).toBeInTheDocument();
    expect(within(sheet).getByText(/^Se borra solo después del \d+ de /)).toBeInTheDocument();
    // Solo: ni vecinos ni una charla sobre eso.
    expect(within(sheet).queryByText("Recuerdos cercanos")).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Charlar" })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Corregir" })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Olvidar" })).toBeInTheDocument();
  });

  it("«Olvidar» pide confirmación; al confirmar cierra, avisa y lleva el foco al buscador", async () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    renderView();
    await userEvent.click(screen.getByRole("button", { name: "Olvidar" }));
    expect(remove.mutateAsync).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "¿Olvidar este recuerdo?" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(async () => {
      fireEvent.click(within(confirm).getByRole("button", { name: "Olvidar" }));
    });
    expect(remove.mutateAsync).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/memoria");
    expect(screen.getAllByText("Olvidado.").length).toBeGreaterThan(0);
    // Las hojas no se cierran solas en jsdom: se espera el tope y el foco va igual.
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("si no se pudo olvidar, lo avisa aunque la hoja ya no esté", async () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    let fail = (_e: Error) => {};
    remove.mutateAsync.mockImplementation(
      () =>
        new Promise<void>((_ok, no) => {
          fail = no;
        }),
    );
    const { rerender } = renderView();
    await userEvent.click(screen.getByRole("button", { name: "Olvidar" }));
    const confirm = screen.getByRole("alertdialog", { name: "¿Olvidar este recuerdo?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Olvidar" }));
    // Se pasa a otro recuerdo mientras tanto: la hoja que lo pidió ya no existe.
    nav.search = `recuerdo=${HABIT_ID}&capa=procedural`;
    lookup.data = { status: "found", item: HABIT_OUT };
    rerender(tree());
    await act(async () => fail(new Error("sin red")));
    expect(screen.getAllByText(/No pude olvidarlo/).length).toBeGreaterThan(0);
  });

  it("al reabrir el mismo recuerdo, vuelve a la lectura", async () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    const { rerender } = renderView();
    await userEvent.click(screen.getByRole("button", { name: "Corregir" }));
    expect(screen.getByRole("textbox", { name: "Texto del recuerdo" })).toBeInTheDocument();
    nav.search = "";
    rerender(tree());
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    rerender(tree());
    expect(screen.queryByRole("textbox", { name: "Texto del recuerdo" })).not.toBeInTheDocument();
  });

  it("la tarjeta tampoco muestra un recuerdo sensible entre los vinculados", () => {
    // El hecho y el momento sensible salieron de la misma charla.
    nodesQuery.data = listOf([FACT, MOMENT]);
    renderView();
    const card = screen.getByRole("article");
    expect(within(card).queryByText(MOMENT.text)).not.toBeInTheDocument();
  });

  it("mientras se olvida, o ya olvidado, no se vuelve a pedir el recuerdo", () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "found", item: FACT_OUT };
    remove.isPending = true;
    renderView();
    expect(lookup.calls.at(-1)?.enabled).toBe(false);
  });

  it("un enlace a un recuerdo que ya no está lo dice", () => {
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    lookup.data = { status: "gone" };
    nodesQuery.data = listOf([MOMENT]);
    renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText("Ya no está")).toBeInTheDocument();
    // Abierta, pide el recuerdo.
    expect(lookup.calls.at(-1)?.enabled).toBe(true);
  });

  it("una capa inválida en la URL no abre nada", () => {
    nav.search = `recuerdo=${FACT_ID}&capa=otra`;
    renderView();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

/** Una memoria con más hechos de los que se trajeron. */
function partial(total: number): MemoryList {
  const list = listOf([FACT, MOMENT, HABIT]);
  // El hecho es lo más viejo de lo que se trajo: lo demás queda a la vista.
  list.semantic = { items: [{ ...FACT_OUT, created_at: EARLIEST }], total };
  return list;
}
const OLD_ID = "00000000-0000-4000-8000-0000000000aa";
const OLD_MOMENT_ID = "00000000-0000-4000-8000-0000000000ab";
const LONG_AGO = "2025-02-03T10:00:00.000Z";

describe("Todos los recuerdos", () => {
  const all = () => screen.getByRole("region", { name: "Todos tus recuerdos" });

  it("con todo a la vista dice cuántos son, sin «Ver más» ni nota en la red", () => {
    renderView();
    expect(within(all()).getByText("3 recuerdos")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
    expect(screen.queryByText(/La red dibuja/)).not.toBeInTheDocument();
  });

  it("si faltan, dice cuántos hay de verdad y «Ver más» trae los de las capas que faltan", async () => {
    nodesQuery.data = partial(81);
    renderView();
    expect(within(all()).getByText("Viendo 3 de 83")).toBeInTheDocument();
    expect(screen.getByText("La red dibuja 3 de 83 recuerdos.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Ver más" }));
    expect(nodesQuery.loadMore).toHaveBeenCalledWith(["semantic"]);
  });

  it("mientras falten, los grupos van sin número", async () => {
    nodesQuery.data = partial(81);
    renderView();
    const headings = () =>
      within(all())
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent?.trim());
    expect(headings()).toEqual(["Hoy"]);
    await userEvent.click(screen.getByRole("radio", { name: "Por tema" }));
    expect(headings()).toEqual(["Estudio", "Sin tema", "Sensibles"]);
  });

  it("«Ver más» suma abajo: no mete filas en el medio de lo que ya se veía", async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const fact = (n: number, days: number) => ({
      ...FACT_OUT,
      id: `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`,
      content: `Dato ${n}`,
      created_at: ago(days),
    });
    const list = listOf([MOMENT]);
    list.episodic.items = [{ ...MOMENT_OUT, occurred_at: ago(9), created_at: ago(9) }];
    list.semantic = { items: [fact(1, 1), fact(2, 5)], total: 3 };
    nodesQuery.data = list;
    const { rerender } = renderView();
    const rows = () => rowsIn(all()).map((row) => row.textContent);
    const before = rows();
    // El momento es más viejo que lo que se trajo de los hechos: todavía puede haber algo antes.
    expect(before).toHaveLength(2);
    expect(within(all()).getByText("Viendo 2 de 4")).toBeInTheDocument();
    nodesQuery.data = {
      ...list,
      semantic: { items: [...list.semantic.items, fact(3, 7)], total: 3 },
    };
    rerender(tree());
    await vi.waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows().slice(0, 2)).toEqual(before);
    expect(within(all()).getByText("4 recuerdos")).toBeInTheDocument();
  });

  it("un momento de otra fecha, guardado hoy, no se esconde", async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const list = listOf([MOMENT]);
    list.episodic = {
      items: [{ ...MOMENT_OUT, occurred_at: ago(40), created_at: ago(0) }],
      total: 2,
    };
    nodesQuery.data = list;
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: "Momentos" }));
    expect(rowsIn(all())).toHaveLength(1);
    expect(within(all()).getByText("Viendo 1 de 2")).toBeInTheDocument();
  });

  it("«Ver más» y la cuenta siguen al filtro", async () => {
    nodesQuery.data = partial(81);
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: "Momentos" }));
    expect(within(all()).getByText("1 recuerdo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
  });

  it("con la última tanda «Ver más» se va y el foco queda en la cuenta", async () => {
    nodesQuery.data = partial(2);
    nodesQuery.loadMore.mockImplementation(async () => {
      const list = partial(2);
      list.semantic.items.push({ ...FACT_OUT, id: OLD_ID, content: "Un dato viejo." });
      nodesQuery.data = list;
    });
    const { rerender } = renderView();
    await userEvent.click(screen.getByRole("button", { name: "Ver más" }));
    rerender(tree());
    expect(within(all()).getByRole("button", { name: /Un dato viejo/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByText("4 recuerdos")).toHaveFocus());
  });

  it("si los que siguen no llegaron, lo dice y deja reintentar", async () => {
    nodesQuery.data = partial(81);
    nodesQuery.failed = true;
    renderView();
    expect(within(all()).getByRole("alert")).toHaveTextContent("No pude traer los que siguen.");
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(nodesQuery.loadMore).toHaveBeenCalledWith(["semantic"]);
  });

  it("buscar con todo a la vista no le pide nada al servidor", async () => {
    renderView();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tesis" } });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(farther.asked.every((q) => q === "")).toBe(true);
  });

  it("si faltan, buscar también busca entre los que no se trajeron, y se pueden abrir", async () => {
    nodesQuery.data = partial(81);
    farther.items = {
      [OLD_ID]: { ...FACT_OUT, id: OLD_ID, content: "Un dato viejo.", created_at: LONG_AGO },
      [OLD_MOMENT_ID]: { ...MOMENT_OUT, id: OLD_MOMENT_ID, summary: "Un momento viejo." },
    };
    const hit = { snippet: "", occurred_at: LONG_AGO };
    farther.search.data = {
      results: [
        { ...hit, layer: "semantic", ref: OLD_ID, score: 0.9 },
        { ...hit, layer: "semantic", ref: FACT_ID, score: 0.8 },
        { ...hit, layer: "episodic", ref: OLD_MOMENT_ID, score: 0.7 },
      ],
    };
    renderView();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "viejo" } });
    const list = await screen.findByRole("list", { name: "De más atrás, lo que más se parece" });
    expect(farther.asked).toContain("viejo");
    // El que ya está a la vista no se repite acá.
    expect(rowsIn(list)).toHaveLength(2);
    // Lo sensible se rotula también acá, aunque el resultado de la búsqueda no lo diga.
    expect(within(list).getByRole("button", { name: /Un momento viejo.*Sensible/ })).toBeVisible();
    await userEvent.click(within(list).getByRole("button", { name: /Un dato viejo/ }));
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/memoria?recuerdo=${OLD_ID}&capa=semantic`,
    );
    // Lo escrito nunca va a la URL.
    expect(replaceState.mock.calls.every((c: unknown[]) => !String(c[2]).includes("viejo"))).toBe(
      true,
    );
  });

  it("si esa búsqueda falla lo dice, y si fueron muchas seguidas, también", async () => {
    nodesQuery.data = partial(81);
    farther.search.isError = true;
    farther.search.error = new ApiError(429, "despacio");
    renderView();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "viejo" } });
    expect(await within(all()).findByRole("alert")).toHaveTextContent(
      /No pude buscar en los de más atrás\. ?Buscaste muchas veces seguidas\. Esperá un minuto\./,
    );
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(farther.search.refetch).toHaveBeenCalled();
  });

  it("una costumbre de un enlace no se da por perdida hasta tener todas", () => {
    nodesQuery.habitsReady = false;
    nav.search = "recuerdo=00000000-0000-4000-8000-0000000000ff&capa=procedural";
    const { rerender } = renderView();
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).queryByText("Ya no está")).not.toBeInTheDocument();
    expect(within(sheet).getByText("Buscando el recuerdo…")).toBeInTheDocument();
    nodesQuery.habitsFailed = true;
    rerender(tree());
    expect(within(sheet).getByText("No pude abrir este recuerdo.")).toBeInTheDocument();
  });

  it("se agrupa por fecha o por tema, con cuántos hay; lo sensible va aparte, sin tema", async () => {
    renderView();
    expect(within(all()).getByRole("heading", { name: "Hoy 3" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Por tema" }));
    const names = within(all())
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(names).toEqual(["Estudio 1", "Sin tema 1", "Sensibles 1"]);
    expect(
      within(screen.getByRole("list", { name: "Sensibles 1" })).getByRole("button", {
        name: /durmiendo/,
      }),
    ).toBeInTheDocument();
  });

  it("la tarjeta dice lo que se puede hacer con cada recuerdo", async () => {
    renderView();
    const card = () => screen.getByRole("article");
    expect(within(card()).getByRole("button", { name: "Corregir u olvidar" })).toBeVisible();
    await userEvent.click(screen.getByRole("radio", { name: "Momentos" }));
    expect(within(card()).getByRole("button", { name: "Ver u olvidar" })).toBeVisible();
  });
});

describe("Las acciones de una fila", () => {
  const row = (name: RegExp) =>
    within(screen.getByRole("region", { name: "Todos tus recuerdos" })).getByRole("button", {
      name,
    });
  const menuOf = (name: RegExp) => {
    fireEvent.contextMenu(row(name), { button: 2 });
    return screen.getByRole("menu", { name: "Acciones del recuerdo" });
  };
  const labels = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent?.trim());

  it("ofrece lo que se puede en cada tipo", () => {
    renderView();
    expect(labels(menuOf(/capítulo 3/))).toEqual(["Ver", "Charlar", "Corregir", "Olvidar"]);
    fireEvent.keyDown(document, { key: "Escape" });
    // Un momento sensible: ni se corrige ni se charla.
    expect(labels(menuOf(/durmiendo/))).toEqual(["Ver", "Olvidar"]);
  });

  it("«Corregir» abre la hoja ya para escribir", async () => {
    lookup.data = { status: "found", item: FACT_OUT };
    const { rerender } = renderView();
    await userEvent.click(within(menuOf(/capítulo 3/)).getByRole("menuitem", { name: "Corregir" }));
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    rerender(tree());
    expect(screen.getByRole("textbox", { name: "Texto del recuerdo" })).toHaveValue(FACT.text);
    // Cerrada y abierta de nuevo por un enlace, se lee como siempre.
    fireEvent(
      screen.getByRole("dialog", { name: "Corregir recuerdo" }),
      new Event("cancel", { cancelable: true }),
    );
    nav.search = "";
    rerender(tree());
    nav.search = `recuerdo=${FACT_ID}&capa=semantic`;
    rerender(tree());
    expect(screen.queryByRole("textbox", { name: "Texto del recuerdo" })).not.toBeInTheDocument();
  });

  it("si ya no se puede corregir, la hoja lo dice y se lee igual", async () => {
    lookup.data = {
      status: "found",
      item: { ...HABIT_OUT, value: { franja: "mañana", dias: "lunes" } },
    };
    const { rerender } = renderView();
    await userEvent.click(
      within(menuOf(/Foco horario/)).getByRole("menuitem", { name: "Corregir" }),
    );
    nav.search = `recuerdo=${HABIT_ID}&capa=procedural`;
    rerender(tree());
    const sheet = screen.getByRole("dialog", { name: "Recuerdo" });
    expect(within(sheet).getByText(/ya no se puede corregir/)).toBeInTheDocument();
    expect(within(sheet).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("«Olvidar» confirma sin abrir la hoja, y el foco pasa a la fila de al lado", async () => {
    nodesQuery.data = listOf([FACT, MOMENT]);
    let done = () => {};
    remove.mutateAsync.mockImplementation(
      () =>
        new Promise<void>((ok) => {
          done = ok;
        }),
    );
    const { rerender } = renderView();
    row(/capítulo 3/).focus();
    await userEvent.click(within(menuOf(/capítulo 3/)).getByRole("menuitem", { name: "Olvidar" }));
    expect(remove.mutateAsync).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "¿Olvidar este recuerdo?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Olvidar" }));
    expect(remove.refs).toContain(FACT_ID);
    // Cerrada la confirmación, el navegador devuelve el foco a la fila.
    act(() => row(/capítulo 3/).focus());
    nodesQuery.data = listOf([MOMENT]);
    await act(async () => done());
    rerender(tree());
    expect(screen.getAllByText("Olvidado.").length).toBeGreaterThan(0);
    expect(row(/durmiendo/)).toHaveFocus();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("si no se pudo olvidar desde la fila, lo avisa y el recuerdo sigue", async () => {
    remove.mutateAsync.mockRejectedValue(new Error("sin red"));
    renderView();
    await userEvent.click(within(menuOf(/capítulo 3/)).getByRole("menuitem", { name: "Olvidar" }));
    const confirm = screen.getByRole("alertdialog", { name: "¿Olvidar este recuerdo?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Olvidar" }));
    expect(screen.getAllByText(/No pude olvidarlo/).length).toBeGreaterThan(0);
    expect(row(/capítulo 3/)).toBeInTheDocument();
  });
});

describe("isFewMemories", () => {
  it("vacía no es casi vacía; de uno a cinco, sí; desde seis, no", () => {
    expect(isFewMemories(0)).toBe(false);
    expect(isFewMemories(1)).toBe(true);
    expect(isFewMemories(FEW_MEMORIES - 1)).toBe(true);
    expect(isFewMemories(FEW_MEMORIES)).toBe(false);
  });
});
