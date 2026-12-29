import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  useMemoryList: () => nodesQuery,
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
};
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
    expect(screen.getByText("No pude traer tus recuerdos").closest("[role=alert]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(nodesQuery.refetch).toHaveBeenCalled();
  });

  it("la red y la lista: tocar un recuerdo abre su hoja sin ir al servidor", async () => {
    renderView();
    expect(screen.getByRole("group", { name: /Red de recuerdos/ })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Todos tus recuerdos" });
    expect(within(list).getAllByRole("button")).toHaveLength(3);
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
      within(screen.getByRole("list", { name: "Todos tus recuerdos" })).getByRole("button", {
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
    const list = screen.getByRole("list", { name: "Todos tus recuerdos" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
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
    expect(
      within(screen.getByRole("list", { name: "Todos tus recuerdos" })).getAllByRole("button"),
    ).toHaveLength(1);
    await userEvent.clear(search);
    await userEvent.type(search, "zzz");
    expect(screen.getByText("No encontré nada con eso.")).toHaveAttribute("role", "status");
  });

  it("buscar también baja en la red lo que no coincide; Enter elige el primero", async () => {
    renderView();
    const net = screen.getByRole("group", { name: /Red de recuerdos/ });
    const fact = within(net).getByRole("button", { name: FACT.text });
    const moment = within(net).getByRole("button", { name: MOMENT.text });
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
    const second = within(net).getByRole("button", { name: MOMENT.text });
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
    within(net).getByRole("button", { name: MOMENT.text }).focus();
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

describe("isFewMemories", () => {
  it("vacía no es casi vacía; de uno a cinco, sí; desde seis, no", () => {
    expect(isFewMemories(0)).toBe(false);
    expect(isFewMemories(1)).toBe(true);
    expect(isFewMemories(FEW_MEMORIES - 1)).toBe(true);
    expect(isFewMemories(FEW_MEMORIES)).toBe(false);
  });
});
