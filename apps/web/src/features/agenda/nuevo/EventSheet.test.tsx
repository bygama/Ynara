import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgendaEvent } from "@ynara/shared-schemas";
import type { ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameActionsContext } from "@/components/frame/FrameContext";
import { type DayEvent, toDayEvents } from "./day";
import { type Call, emptyDb, type FakeDb, fakeApi, Providers } from "./testing";
import { toLocalInput } from "./time";

let db: FakeDb = emptyDb();
const calls: Call[] = [];
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: {
    get: (p: string) => fakeApi(db, calls).get(p),
    post: (p: string, b: unknown) => fakeApi(db, calls).post(p, b),
    patch: (p: string, b: unknown) => fakeApi(db, calls).patch(p, b),
    delete: (p: string) => fakeApi(db, calls).delete(p),
  },
}));
const notifies = vi.hoisted(() => ({ value: false }));
vi.mock("@/features/push/useWillNotify", () => ({ useWillNotify: () => notifies.value }));

const { EventSheet } = await import("./EventSheet");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

// Lunes 14 de diciembre de 2026, 12:00.
const NOW = new Date(2026, 11, 14, 12, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);
const ID = "0193d002-0000-4000-8000-000000000001";
const base: AgendaEvent = {
  id: ID,
  title: "Reunión con cátedra",
  start_at: at(16, 16).toISOString(),
  duration_min: 45,
  mode: "estudio",
  status: "confirmed",
  location: "Aula 3",
};
const occurrence = (e: AgendaEvent) =>
  toDayEvents([
    { master: e, start_at: e.start_at, recurring: Boolean(e.recurrence?.length) },
  ])[0] as DayEvent;

/** Una promesa que se suelta a mano. */
function gate() {
  let open = () => {};
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { wait, open };
}

const onClose = vi.fn();
const fillField = vi.fn();
const sheetFor = (event: DayEvent | null, day?: DayEvent[]) => (
  <Providers>
    <FrameActionsContext.Provider
      value={{ openVoice: vi.fn(), openPalette: vi.fn(), openModePicker: vi.fn(), fillField }}
    >
      <EventSheet event={event} now={NOW} day={day} onClose={onClose} onDelete={() => {}} />
    </FrameActionsContext.Provider>
  </Providers>
);
function show(event: AgendaEvent, day?: DayEvent[]) {
  db.events = [{ ...event }];
  render(sheetFor(occurrence(event), day));
  return screen.getByRole("dialog", { name: event.title });
}

beforeEach(() => {
  db = emptyDb();
  calls.length = 0;
  notifies.value = false;
  onClose.mockReset();
  fillField.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("EventSheet en lectura", () => {
  it("dice cuándo es, cuánto falta, el modo, el lugar y lo que dura", () => {
    const sheet = show(base);
    expect(within(sheet).getByText("El miércoles, 16:00 a 16:45")).toBeInTheDocument();
    expect(within(sheet).getByText("en 2 días")).toBeInTheDocument();
    expect(within(sheet).getByText("Estudio · Aula 3 · 45 min")).toBeInTheDocument();
  });

  it("muestra lo que hay alrededor ese día, y nada si todavía no se sabe", () => {
    const before = occurrence({
      ...base,
      id: "b",
      title: "Bloque de tesis",
      start_at: at(16, 9).toISOString(),
      duration_min: 120,
    });
    const sheet = show(base, [before, occurrence(base)]);
    const rows = within(sheet)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(rows).toEqual(["09:00Bloque de tesis", "5 h libres", "16:00Reunión con cátedra"]);
  });

  it("sin los datos del día no afirma que está libre", () => {
    const sheet = show(base);
    expect(within(sheet).queryByText("Ese día")).not.toBeInTheDocument();
  });

  it("avisa con quién se pisa", () => {
    const clash = occurrence({
      ...base,
      id: "c",
      title: "Llamada con Sofi",
      start_at: at(16, 16, 30).toISOString(),
      duration_min: 60,
    });
    const sheet = show(base, [occurrence(base), clash]);
    expect(within(sheet).getByText("Se pisa 15 min con «Llamada con Sofi».")).toBeInTheDocument();
  });

  it("promete el aviso solo si va a llegar", () => {
    notifies.value = true;
    expect(within(show(base)).getByText(/Te aviso/)).toBeInTheDocument();
  });

  it("no lo promete si ya empieza", () => {
    notifies.value = true;
    const soon = { ...base, start_at: at(14, 12, 5).toISOString() };
    expect(within(show(soon)).queryByText(/Te aviso/)).not.toBeInTheDocument();
  });

  it("de Google: solo lectura, sin editar, mover ni duplicar", () => {
    const sheet = show({ ...base, source: "google" });
    expect(within(sheet).getByText(/solo lectura/)).toBeInTheDocument();
    for (const name of [/Editar/, /Mover/, /Duplicar/, /Borrar/]) {
      expect(within(sheet).queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("«Prepararme» cierra y deja el pedido escrito, sin mandarlo", async () => {
    const sheet = show({ ...base });
    // La hoja sigue abierta en este banco (el padre no la cierra): se cierra a mano.
    onClose.mockImplementation(() => (sheet as HTMLDialogElement).close());
    await userEvent.click(within(sheet).getByRole("button", { name: "Prepararme" }));
    expect(onClose).toHaveBeenCalled();
    await waitFor(() =>
      expect(fillField).toHaveBeenCalledWith(
        "Ayudame a preparar «Reunión con cátedra», el miércoles 16 hs. ",
      ),
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("EventSheet: editar, mover y duplicar", () => {
  it("«Editar» manda solo lo que cambió, y «Deshacer» lo vuelve atrás", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Editar" }));
    const sheet = screen.getByRole("dialog", { name: "Editar evento" });
    const title = within(sheet).getByRole("textbox", { name: "Qué" });
    expect(title).toHaveFocus();
    await user.clear(title);
    await user.type(title, "Reunión final");
    await user.clear(within(sheet).getByRole("textbox", { name: /Dónde/ }));
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    const path = `/v1/events/${ID}`;
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path,
        body: { title: "Reunión final", location: null },
      }),
    );
    expect(onClose).toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path,
        body: { title: "Reunión con cátedra", location: "Aula 3" },
      }),
    );
  });

  it("guardar sin cambios vuelve a la lectura sin pedir nada", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByRole("button", { name: "Editar" })).toHaveFocus();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("una serie se edita entera: sin mover, sin duplicar y sin tocar la fecha", async () => {
    const user = userEvent.setup();
    const sheet = show({
      ...base,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
      time_zone: "America/Argentina/Buenos_Aires",
    });
    expect(within(sheet).getByText("Los miércoles")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Mover" })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Duplicar" })).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Editar" }));
    expect(screen.queryByLabelText("Cuándo")).not.toBeInTheDocument();
    expect(screen.getByText(/todas las fechas de la serie/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Vida" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: `/v1/events/${ID}`,
        body: { mode: "vida" },
      }),
    );
  });

  it("«Duplicar» propone la semana que viene y crea otro", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Duplicar" }));
    expect(screen.getByLabelText("Cuándo")).toHaveValue(toLocalInput(at(23, 16)));
    await user.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      title: "Reunión con cátedra",
      duration_min: 45,
      mode: "estudio",
      location: "Aula 3",
    });
    const body = calls.find((c) => c.method === "POST")?.body as { start_at: string };
    expect(new Date(body.start_at)).toEqual(at(23, 16));
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("«Mover» cambia solo cuándo es, y «Deshacer» lo devuelve", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Mover" }));
    fireEvent.change(screen.getByLabelText("Cuándo"), {
      target: { value: toLocalInput(at(17, 10)) },
    });
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    const sent = () =>
      calls.filter((c) => c.method === "PATCH").map((c) => c.body as Partial<AgendaEvent>);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(Object.keys(sent()[0] ?? {})).toEqual(["start_at"]);
    expect(new Date(sent()[0]?.start_at ?? "")).toEqual(at(17, 10));
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(new Date(sent()[1]?.start_at ?? "")).toEqual(at(16, 16));
  });

  it("cancelar «Mover» devuelve el foco a «Mover»", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Mover" }));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("button", { name: "Mover" })).toHaveFocus();
  });

  it("al reabrir el mismo evento, vuelve a la lectura", async () => {
    const e = occurrence(base);
    const { rerender } = render(sheetFor(e));
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    rerender(sheetFor(null));
    rerender(sheetFor(e));
    expect(screen.getByRole("dialog", { name: base.title })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Qué" })).not.toBeInTheDocument();
  });

  it("un guardado lento no cierra la hoja de otro evento, y si falla lo avisa", async () => {
    const user = userEvent.setup();
    const other = { ...base, id: "0193d002-0000-4000-8000-000000000002", title: "Dentista" };
    const editAndLeave = async (rerender: (ui: ReactElement) => void) => {
      await user.click(screen.getByRole("button", { name: "Editar" }));
      await user.type(screen.getByRole("textbox", { name: "Qué" }), "!");
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      rerender(sheetFor(null));
      rerender(sheetFor(occurrence(other)));
    };
    db.events = [{ ...base }];
    const slow = gate();
    db.patchGate = slow.wait;
    const { rerender } = render(sheetFor(occurrence(base)));
    await editAndLeave(rerender);
    // Mientras ese guardado sigue, no se manda otro.
    await user.click(screen.getByRole("button", { name: "Duplicar" }));
    expect(screen.getByRole("button", { name: "Agendar" })).toBeDisabled();
    slow.open();
    expect((await screen.findAllByText("Guardado.")).length).toBeGreaterThan(0);
    expect(onClose).not.toHaveBeenCalled();

    const failing = gate();
    db.patchGate = failing.wait;
    db.events = [];
    rerender(sheetFor(occurrence(base)));
    await editAndLeave(rerender);
    failing.open();
    expect((await screen.findAllByText(/No pude guardarlo/)).length).toBeGreaterThan(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("si no se pudo guardar, lo dice y no se pierde lo escrito", async () => {
    const user = userEvent.setup();
    await user.click(within(show(base)).getByRole("button", { name: "Editar" }));
    db.events = [];
    await user.type(screen.getByRole("textbox", { name: "Qué" }), "!");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText(/No pude guardarlo/)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("textbox", { name: "Qué" })).toHaveValue("Reunión con cátedra!");
    expect(onClose).not.toHaveBeenCalled();
  });
});
