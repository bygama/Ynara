import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { type AgendaEvent, AgendaEventSchema } from "@ynara/shared-schemas";
import type { ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameActionsContext } from "@/components/frame/FrameContext";
import { type DayEvent, toDayEvents } from "./day";
import { type Call, emptyDb, type FakeDb, fakeApi, Providers } from "./testing";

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

const prefs = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/features/profile/api", () => ({
  useMe: () => ({ data: { preferences: prefs.value } }),
}));

const expand = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/agenda/expand", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ynara/core/features/agenda/expand")>();
  expand.mockImplementation(real.expand);
  return { ...real, expand };
});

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
  prefs.value = {};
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
    expect(screen.getByText("Te aviso unos 10 minutos antes.")).toBeInTheDocument();
  });

  it("con los avisos de eventos apagados no dice nada", () => {
    expect(within(show(base)).queryByText(/Te aviso/)).not.toBeInTheDocument();
  });

  it("dice la anticipación elegida, y no la promete si ya no llega a tiempo", () => {
    notifies.value = true;
    prefs.value = { notify_events_lead_min: 60 };
    expect(within(show(base)).getByText("Te aviso una hora antes.")).toBeInTheDocument();
    cleanup();
    const near = { ...base, start_at: at(14, 12, 40).toISOString() };
    expect(within(show(near)).queryByText(/Te aviso/)).not.toBeInTheDocument();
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

  it("una serie se edita entera: sin duplicar y sin tocar la fecha", async () => {
    const user = userEvent.setup();
    const sheet = show({
      ...base,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
      time_zone: "America/Argentina/Buenos_Aires",
    });
    expect(within(sheet).getByText("Los miércoles")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Duplicar" })).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Editar" }));
    expect(screen.queryByLabelText("Cuándo")).not.toBeInTheDocument();
    expect(screen.getByText(/todas las fechas de la serie/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Vida" }));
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
    expect(screen.getByRole("button", { name: "El 23 de diciembre" })).toBeInTheDocument();
    expect(screen.getByLabelText("Hora")).toHaveValue("16:00");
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
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("el jueves a las 10");
    expect(screen.getByText("Entendí el jueves 10 hs.")).toBeInTheDocument();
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
    // Mientras ese guardado sigue, no se manda otro del mismo; los demás se guardan igual.
    await user.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
    rerender(sheetFor(null));
    rerender(sheetFor(occurrence(base)));
    await user.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    rerender(sheetFor(null));
    rerender(sheetFor(occurrence(other)));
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

  const weekly: AgendaEvent = {
    ...base,
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  it("de una serie se borra solo esta fecha, y «Deshacer» la devuelve", async () => {
    const user = userEvent.setup();
    await user.click(within(show(weekly)).getByRole("button", { name: "Borrar" }));
    await user.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    const line = `EXDATE:${at(16, 16)
      .toISOString()
      .replace(/[-:]|\.\d+/g, "")}`;
    const sent = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);
    await waitFor(() =>
      expect(sent()).toEqual([{ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", line] }]),
    );
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(sent()[1]).toEqual({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] }));
  });

  const patches = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);

  it("saltear una fecha no devuelve otra que se sacó después de abrir la hoja", async () => {
    const user = userEvent.setup();
    const other = "EXDATE:20261223T190000Z";
    const sheet = show(weekly);
    db.events = [{ ...weekly, recurrence: [...(weekly.recurrence ?? []), other] }];
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await user.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    await waitFor(() =>
      expect(patches()).toEqual([
        { recurrence: [weekly.recurrence?.[0], other, expect.stringMatching(/^EXDATE:20261216/)] },
      ]),
    );
  });

  it("cambiar la repetición, y deshacerlo, conserva lo que se salteó en el medio", async () => {
    const user = userEvent.setup();
    const before = "EXDATE:20261223T190000Z";
    const after = "EXDATE:20261230T190000Z";
    show(weekly);
    db.events = [{ ...weekly, recurrence: [...(weekly.recurrence ?? []), before] }];
    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("radio", { name: "Todos los días" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toMatchObject({ recurrence: ["RRULE:FREQ=DAILY", before] });
    const undo = await screen.findByRole("button", { name: "Deshacer" });
    const saved = db.events[0];
    db.events = [{ ...weekly, recurrence: [...(saved?.recurrence ?? []), after] }];
    await user.click(undo);
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toMatchObject({ recurrence: [weekly.recurrence?.[0], before, after] });
  });

  it("dejar de repetir, y deshacerlo, no devuelve una fecha que se salteó en otro lado", async () => {
    const user = userEvent.setup();
    const skipped = "EXDATE:20261223T190000Z";
    show(weekly);
    db.events = [{ ...weekly, recurrence: [...(weekly.recurrence ?? []), skipped] }];
    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("radio", { name: "Nunca" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toMatchObject({ recurrence: null });
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toMatchObject({ recurrence: [weekly.recurrence?.[0], skipped] });
  });

  it("al borrar, las fechas de la serie se miran una sola vez", async () => {
    const user = userEvent.setup();
    const e = occurrence(weekly);
    const { rerender } = render(sheetFor(e));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(screen.getByRole("button", { name: /Solo esta fecha/ })).toBeInTheDocument();
    expand.mockClear();
    rerender(sheetFor(e));
    expect(expand).not.toHaveBeenCalled();
  });

  it("si es la única fecha que queda, ofrece borrar el evento entero", async () => {
    const user = userEvent.setup();
    const only = { ...weekly, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261220"] };
    await user.click(within(show(only)).getByRole("button", { name: "Borrar" }));
    expect(screen.queryByRole("button", { name: /Solo esta fecha/ })).toBeNull();
    expect(screen.getByRole("button", { name: /El evento entero/ })).toBeInTheDocument();
  });

  it("si las otras fechas se sacaron en otro lado, saltear la última borra el evento", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const two = { ...weekly, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261227"] };
    db.events = [{ ...two, recurrence: [...two.recurrence, "EXDATE;VALUE=DATE:20261223"] }];
    const e = occurrence(two);
    render(
      <Providers>
        <EventSheet event={e} now={NOW} onClose={onClose} onDelete={onDelete} />
      </Providers>,
    );
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    await user.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(e));
    expect(patches()).toEqual([]);
  });

  it("uno de todo el día de otro huso que deja de repetirse queda en su día", async () => {
    const user = userEvent.setup();
    // Las 00:00 del 16 en Tokio.
    const start_at = "2026-12-15T15:00:00.000Z";
    show({ ...weekly, start_at, duration_min: 24 * 60, all_day: true, time_zone: "Asia/Tokyo" });
    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("radio", { name: "Nunca" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    const { start_at: sent } = patches()[0] as { start_at: string };
    expect(new Date(sent).toISOString()).toBe(start_at);
  });

  it("borrar toda la serie pide elegirla; uno solo se borra de un toque", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const e = occurrence(weekly);
    render(
      <Providers>
        <EventSheet event={e} now={NOW} onClose={onClose} onDelete={onDelete} />
      </Providers>,
    );
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /Toda la serie/ }));
    expect(onDelete).toHaveBeenCalledWith(e);
  });

  it("las notas se leen y el enlace se abre aparte; uno que no es web no se ofrece", () => {
    const sheet = show({ ...base, notes: "Llevar el DNI", meeting_url: "https://meet.test/abc" });
    expect(within(sheet).getByText("Llevar el DNI")).toBeInTheDocument();
    const link = within(sheet).getByRole("link", { name: "Entrar a la reunión" });
    expect(link).toHaveAttribute("href", "https://meet.test/abc");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("un enlace que no es http ni https no se ofrece", () => {
    const sheet = show({ ...base, meeting_url: "javascript:alert(1)" });
    expect(within(sheet).queryByRole("link")).not.toBeInTheDocument();
  });

  it("editar las notas y el enlace: un enlace raro no se guarda, y vaciarlo lo borra", async () => {
    const user = userEvent.setup();
    show({ ...base, notes: "Vieja", meeting_url: "https://meet.test/abc" });
    await user.click(screen.getByRole("button", { name: "Editar" }));
    const url = screen.getByLabelText("Enlace de la reunión");
    await user.clear(url);
    await user.click(url);
    await user.paste("javascript:alert(1)");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(screen.getByText("Pegá un enlace que empiece con https://.")).toBeInTheDocument();
    // Lo mismo que rechaza el backend: usuario y contraseña, o más de 2048 caracteres.
    for (const [text, said] of [
      ["https://juan:clave@meet.test/abc", /usuario|contraseña/],
      [`https://meet.test/${"a".repeat(2048)}`, "El enlace es demasiado largo."],
    ] as const) {
      await user.clear(url);
      await user.click(url);
      await user.paste(text);
      await user.click(screen.getByRole("button", { name: "Guardar" }));
      expect(screen.getByText(said)).toBeInTheDocument();
    }
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    await user.clear(url);
    await user.clear(screen.getByLabelText("Notas"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        notes: null,
        meeting_url: null,
      }),
    );
  });

  it("se copia como texto y la dirección sola, sin abrir ningún mapa", async () => {
    const user = userEvent.setup();
    const sheet = show(base);
    const pick = async (name: string) => {
      await user.click(within(sheet).getByRole("button", { name: "Copiar o descargar" }));
      await user.click(await screen.findByRole("menuitem", { name }));
    };
    await pick("Copiar la dirección");
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("Aula 3"));
    await pick("Copiar como texto");
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        "Reunión con cátedra\nMiércoles 16 de diciembre, 16:00 a 16:45\nAula 3",
      ),
    );
  });

  it("sin lugar no ofrece copiar la dirección", async () => {
    const user = userEvent.setup();
    const sheet = show({ ...base, location: null });
    await user.click(within(sheet).getByRole("button", { name: "Copiar o descargar" }));
    expect(await screen.findByRole("menuitem", { name: "Copiar como texto" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Copiar la dirección" })).toBeNull();
  });

  it("al mover a una hora ocupada dice con qué se pisa y ofrece el próximo rato libre", async () => {
    const user = userEvent.setup();
    const { rerender } = render(sheetFor(null));
    db.events = [
      { ...base },
      { ...base, id: `${ID.slice(0, -1)}2`, title: "Dentista", start_at: at(17, 10).toISOString() },
    ];
    rerender(sheetFor(occurrence(base)));
    await user.click(screen.getByRole("button", { name: "Mover" }));
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("el jueves a las 10");
    expect(await screen.findByText(/Se pisa 45 min con «Dentista»\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pasarlo a las 11" }));
    expect(screen.queryByText(/Se pisa/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Hora")).toHaveValue("11:00");
  });
});

describe("deshacer un cambio de repetición", () => {
  const weekly: AgendaEvent = {
    ...base,
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const RULE = weekly.recurrence?.[0];
  const skipped = "EXDATE:20261223T190000Z";
  const stored = () => db.events.find((e) => e.id === ID);
  /** Abre lo guardado en su fecha del día `d` y le pone otra repetición. */
  const change = async (rerender: (ui: ReactElement) => void, d: number, to: string) => {
    const master = AgendaEventSchema.parse(stored());
    const before = calls.filter((c) => c.method === "PATCH").length;
    rerender(sheetFor(null));
    rerender(
      sheetFor(
        toDayEvents([
          {
            master,
            start_at: at(d, 16).toISOString(),
            recurring: Boolean(master.recurrence?.length),
          },
        ])[0] as DayEvent,
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: to }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(before + 1));
    await screen.findAllByRole("button", { name: "Deshacer" });
  };
  /** El último aviso, o el anterior. */
  const undo = async (which: "last" | "first") => {
    const buttons = await screen.findAllByRole("button", { name: "Deshacer" });
    const button = which === "last" ? buttons.at(-1) : buttons[0];
    await userEvent.click(button as HTMLElement);
    // El aviso tocado se va: el próximo no puede ser el mismo.
    await waitFor(() => expect(button).not.toBeInTheDocument());
  };
  const start = (recurrence: (string | undefined)[] = [RULE]) => {
    db.events = [{ ...weekly, recurrence: recurrence as string[] }];
    return render(sheetFor(null)).rerender;
  };

  it("no vuelve a sacar una fecha que se devolvió con la hoja abierta", async () => {
    const rerender = start();
    // La hoja se abrió cuando esa fecha estaba salteada.
    rerender(sheetFor(occurrence({ ...weekly, recurrence: [RULE as string, skipped] })));
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: "Todos los días" }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual([RULE]));
  });

  it("no devuelve una fecha que se salteó en otra pestaña con la hoja abierta", async () => {
    const rerender = start([RULE, skipped]);
    rerender(sheetFor(occurrence(weekly)));
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: "Todos los días" }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual([RULE, skipped]));
  });

  it("dos cambios deshechos del último al primero vuelven a lo del principio", async () => {
    const rerender = start([RULE, skipped]);
    await change(rerender, 16, "Todos los días");
    await change(rerender, 16, "De lunes a viernes");
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual(["RRULE:FREQ=DAILY", skipped]));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual([RULE, skipped]));
  });

  it("deshacer el primero con otro encima no lo pisa, y lo dice", async () => {
    const rerender = start([RULE, skipped]);
    await change(rerender, 16, "Todos los días");
    await change(rerender, 16, "De lunes a viernes");
    const now = stored()?.recurrence;
    await undo("first");
    expect((await screen.findAllByText(/la repetición cambió después/)).length).toBeGreaterThan(0);
    expect(stored()?.recurrence).toEqual(now);
    // El rechazo trae otra vez su «Deshacer»: sacado el de arriba, vuelve a lo del principio.
    await undo("first");
    await waitFor(() => expect(stored()?.recurrence).toEqual(["RRULE:FREQ=DAILY", skipped]));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual([RULE, skipped]));
  });

  it("si después dejó de repetirse, deshacer el primero no pierde las fechas de antes", async () => {
    const rerender = start([RULE, skipped]);
    await change(rerender, 16, "Todos los días");
    await change(rerender, 30, "Nunca");
    expect(new Date(stored()?.start_at ?? "")).toEqual(at(30, 16));
    await undo("first");
    expect((await screen.findAllByText(/la repetición cambió después/)).length).toBeGreaterThan(0);
    expect(new Date(stored()?.start_at ?? "")).toEqual(at(30, 16));
    await undo("first");
    await waitFor(() => expect(new Date(stored()?.start_at ?? "")).toEqual(at(16, 16)));
    expect(stored()?.recurrence).toEqual(["RRULE:FREQ=DAILY", skipped]);
  });

  it("dejar de repetirse y volver a repetirse se deshace sin perder la serie", async () => {
    const rerender = start([RULE, skipped]);
    await change(rerender, 30, "Nunca");
    await change(rerender, 30, "Todos los días");
    await undo("first");
    expect((await screen.findAllByText(/la repetición cambió después/)).length).toBeGreaterThan(0);
    await undo("first");
    await waitFor(() => expect(stored()?.recurrence).toBeNull());
    expect(new Date(stored()?.start_at ?? "")).toEqual(at(30, 16));
  });

  it.each([
    "Nunca",
    "Todos los días",
  ])("si «%s» entró pero se cortó la red, guardar de nuevo y deshacer vuelve a la serie", async (to) => {
    const rerender = start([RULE, skipped]);
    rerender(
      sheetFor({
        ...occurrence({ ...weekly, recurrence: [RULE as string, skipped] }),
        start: at(30, 16),
        at: at(30, 16),
      }),
    );
    db.lost = ["PATCH"];
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: to }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await screen.findByText(/No sé si se guardó/);
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toEqual([RULE, skipped]));
    expect(new Date(stored()?.start_at ?? "")).toEqual(at(16, 16));
  });

  it("si la hoja era vieja, deshacer vuelve a lo que había guardado", async () => {
    const rerender = start();
    // En otra pestaña dejó de repetirse y quedó el 30.
    db.events = [{ ...weekly, recurrence: null, start_at: at(30, 16).toISOString() }];
    rerender(sheetFor(occurrence(weekly)));
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: "Todos los días" }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await undo("last");
    await waitFor(() => expect(stored()?.recurrence).toBeNull());
    expect(new Date(stored()?.start_at ?? "")).toEqual(at(30, 16));
  });
});

describe("si se corta la red, no afirma que falló", () => {
  const weekly: AgendaEvent = {
    ...base,
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const says = async (text: RegExp) =>
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
  const edit = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Editar" }));
    await userEvent.click(screen.getByRole("radio", { name: "Vida" }));
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
  };

  it("al editar", async () => {
    show(base);
    db.lost = ["PATCH"];
    await edit();
    await says(/No sé si se guardó\. Fijate en la agenda\./);
    expect(screen.queryByText(/No pude/)).toBeNull();
    expect(screen.getByRole("radio", { name: "Vida" })).toBeChecked();
  });

  it("al deshacer lo editado", async () => {
    show(base);
    await edit();
    await screen.findByRole("button", { name: "Deshacer" });
    db.lost = ["PATCH"];
    await userEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await says(/No sé si se deshizo\. Fijate en la agenda\./);
    expect(screen.queryByText(/No pude/)).toBeNull();
  });

  it("al borrar solo una fecha", async () => {
    show(weekly);
    db.lost = ["PATCH"];
    await userEvent.click(screen.getByRole("button", { name: "Borrar" }));
    await userEvent.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    await says(/No sé si se borró\. Fijate en la agenda\./);
    expect(screen.queryByText(/No pude/)).toBeNull();
  });

  it("si ni siquiera pudo leer la serie, no salió nada: ahí sí falló", async () => {
    show(weekly);
    db.eventLost = true;
    await userEvent.click(screen.getByRole("button", { name: "Borrar" }));
    await userEvent.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    await says(/No pude borrar esa fecha/);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});

describe("mover una sola fecha de una serie", () => {
  const weekly: AgendaEvent = {
    ...base,
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const skipped = `EXDATE:${at(16, 16)
    .toISOString()
    .replace(/[-:]|\.\d+/g, "")}`;
  const sent = (method: string) => calls.filter((c) => c.method === method);
  const loose = () => db.events.find((e) => e.id !== ID);
  /** Abre «Mover» y elige el jueves 17 a las 10. */
  const pick = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Mover" }));
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("el jueves a las 10");
  };
  const save = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole("button", { name: "Guardar" }));

  it("dice que es solo esta fecha y ofrece solo cuándo y cuánto dura", async () => {
    const user = userEvent.setup();
    show(weekly);
    await user.click(screen.getByRole("button", { name: "Mover" }));
    expect(screen.getByRole("dialog", { name: "Mover solo esta fecha" })).toBeInTheDocument();
    expect(screen.getByText(/Las demás de la serie quedan igual/)).toBeInTheDocument();
    expect(screen.getByLabelText("Cuándo")).toHaveFocus();
    for (const name of ["Qué", "Dónde", "Notas"]) {
      expect(screen.queryByRole("textbox", { name })).toBeNull();
    }
    expect(screen.queryByRole("radio", { name: "Vida" })).toBeNull();
    expect(screen.queryByText("Más opciones")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("button", { name: "Mover" })).toHaveFocus();
  });

  it("mueve esa fecha y «Deshacer» la devuelve antes de borrar el suelto", async () => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [move] = sent("POST");
    expect(move?.path).toBe(`/v1/events/${ID}/occurrences/move`);
    const body = move?.body as { occurrence_start: string; start_at: string };
    expect(Object.keys(body)).toEqual(["occurrence_start", "start_at"]);
    expect(new Date(body.occurrence_start)).toEqual(at(16, 16));
    expect(new Date(body.start_at)).toEqual(at(17, 10));
    expect(sent("PATCH")).toEqual([]);
    const id = loose()?.id;

    // En el medio se saltea otra: «Deshacer» no la devuelve.
    const other = "EXDATE:20261223T190000Z";
    db.events[0]?.recurrence?.push(other);
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(sent("DELETE")).toHaveLength(1));
    expect(calls.filter((c) => c.method === "PATCH" || c.method === "DELETE")).toEqual([
      {
        method: "PATCH",
        path: `/v1/events/${ID}`,
        body: { recurrence: [weekly.recurrence?.[0], other] },
      },
      { method: "DELETE", path: `/v1/events/${id}` },
    ]);
  });

  it("manda la duración solo si cambió, y sin cambios no manda nada", async () => {
    const user = userEvent.setup();
    show(weekly);
    await user.click(screen.getByRole("button", { name: "Mover" }));
    await save(user);
    expect(await screen.findByRole("button", { name: "Mover" })).toHaveFocus();
    expect(sent("POST")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Mover" }));
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("el miércoles a las 16 por 2 horas");
    await save(user);
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0]?.body).toMatchObject({ duration_min: 120 });
  });

  it("avisa si cae sobre otra fecha de la misma serie, pero no sobre la que se mueve", async () => {
    const user = userEvent.setup();
    const { rerender } = render(sheetFor(null));
    const daily = { ...weekly, recurrence: ["RRULE:FREQ=DAILY"] };
    db.events = [{ ...daily }];
    rerender(sheetFor(occurrence(daily)));
    await user.click(screen.getByRole("button", { name: "Mover" }));
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("el miércoles a las 16:15");
    await waitFor(() => expect(calls.some((c) => c.path.startsWith("/v1/events?"))).toBe(true));
    expect(screen.queryByText(/Se pisa/)).toBeNull();
    await user.clear(screen.getByLabelText("Cuándo"));
    await user.paste("el jueves a las 16:15");
    expect(
      await screen.findByText("Se pisa 30 min con «Reunión con cátedra»."),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "ya no está en la serie",
      409,
      { detail: { code: "occurrence_not_found" } },
      /ya no está en la serie/,
    ],
    ["viene de Google", 409, { detail: { code: "event_read_only" } }, /es de solo lectura/],
    ["la serie está llena", 422, { detail: "recurrence es demasiado larga." }, /demasiadas fechas/],
    ["otro error", 500, null, /No pude guardarlo/],
  ])("si falla (%s) lo explica y conserva lo elegido", async (_why, status, body, says) => {
    const user = userEvent.setup();
    show(weekly);
    db.moveFails = new ApiError(status, body);
    await pick(user);
    await save(user);
    const alert = await screen.findByText(says);
    expect(alert).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText("Hora")).toHaveValue("10:00");
    expect(screen.getByText(/el jueves 10 hs · 45 min/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("mientras se mueve, no deja guardar otro cambio de la misma serie", async () => {
    const user = userEvent.setup();
    const { rerender } = render(sheetFor(occurrence(weekly)));
    db.events = [{ ...weekly }];
    const slow = gate();
    db.moveGate = slow.wait;
    await pick(user);
    await save(user);
    rerender(sheetFor(null));
    const next = toDayEvents([
      { master: weekly, start_at: at(23, 16).toISOString(), recurring: true },
    ])[0] as DayEvent;
    rerender(sheetFor(next));
    await user.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    slow.open();
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("si «Deshacer» no puede devolver la fecha, no borra el suelto", async () => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    db.patchDown = true;
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    expect((await screen.findAllByText("No pude deshacerlo.")).length).toBeGreaterThan(0);
    expect(sent("DELETE")).toEqual([]);
    expect(loose()).toBeDefined();
  });

  /** La serie vista en su fecha del día `d`. */
  const on = (d: number) =>
    toDayEvents([
      { master: weekly, start_at: at(d, 16).toISOString(), recurring: true },
    ])[0] as DayEvent;
  const series = () => db.events.find((e) => e.id === ID);
  const says = async (text: RegExp) =>
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
  const undo = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(await screen.findByRole("button", { name: "Deshacer" }));

  it("dos «Deshacer» seguidos en la misma serie devuelven las dos fechas", async () => {
    const user = userEvent.setup();
    db.events = [{ ...weekly }];
    const { rerender } = render(sheetFor(on(16)));
    await pick(user);
    await save(user);
    await screen.findByRole("button", { name: "Deshacer" });
    rerender(sheetFor(on(23)));
    await pick(user);
    await save(user);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Deshacer" })).toHaveLength(2),
    );
    const slow = gate();
    db.patchGate = slow.wait;
    for (const button of screen.getAllByRole("button", { name: "Deshacer" })) {
      await user.click(button);
    }
    slow.open();
    await waitFor(() => expect(sent("DELETE")).toHaveLength(2));
    expect(series()?.recurrence).toEqual(weekly.recurrence);
    expect(db.events).toHaveLength(1);
  });

  it("deshacer un salteo mientras se saltea otra fecha deja bien las dos", async () => {
    const user = userEvent.setup();
    db.events = [{ ...weekly }];
    const { rerender } = render(sheetFor(on(16)));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    await user.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    const back = await screen.findByRole("button", { name: "Deshacer" });
    rerender(sheetFor(on(23)));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    const slow = gate();
    db.patchGate = slow.wait;
    await user.click(back);
    await user.click(screen.getByRole("button", { name: /Solo esta fecha/ }));
    slow.open();
    await waitFor(() => expect(sent("PATCH")).toHaveLength(3));
    await waitFor(() =>
      expect(series()?.recurrence).toEqual([
        weekly.recurrence?.[0],
        expect.stringMatching(/^EXDATE:20261223/),
      ]),
    );
  });

  it("cambiar la repetición no vuelve a sacar una fecha que se devolvió con la hoja abierta", async () => {
    const user = userEvent.setup();
    show({ ...weekly, recurrence: [...(weekly.recurrence ?? []), "EXDATE:20261223T190000Z"] });
    db.events = [{ ...weekly }];
    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.click(screen.getByRole("radio", { name: "Todos los días" }));
    await save(user);
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    expect(sent("PATCH")[0]?.body).toEqual({ recurrence: ["RRULE:FREQ=DAILY"] });
  });

  it("si la regla cambió en el medio, «Deshacer» deja la fecha donde está y lo dice", async () => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    await screen.findByRole("button", { name: "Deshacer" });
    Object.assign(series() ?? {}, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=FR", skipped] });
    await undo(user);
    await says(/La serie cambió: dejé la fecha donde la moviste/);
    expect(sent("DELETE")).toEqual([]);
    expect(loose()).toBeDefined();
  });

  it.each([
    ["el guardado", ["PATCH"]],
    ["el borrado", ["DELETE"]],
    ["los dos", ["PATCH", "DELETE"]],
  ] as const)("si se corta la red en %s al deshacer, sigue y no dice nada falso", async (_w, lost) => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    await screen.findByRole("button", { name: "Deshacer" });
    db.lost = [...lost];
    await undo(user);
    await waitFor(() => expect(loose()).toBeUndefined());
    await waitFor(() => expect(db.lost).toEqual([]));
    expect(series()?.recurrence).toEqual(weekly.recurrence);
    expect(screen.queryByText(/No pude|Quedaron las dos|No sé/)).toBeNull();
  });

  it("si no puede volver a leer la serie, dice que no sabe y refresca la agenda", async () => {
    const user = userEvent.setup();
    const { rerender } = render(sheetFor(null));
    db.events = [{ ...weekly }];
    rerender(sheetFor(occurrence(weekly)));
    await pick(user);
    await save(user);
    await screen.findByRole("button", { name: "Deshacer" });
    db.lost = ["PATCH"];
    const slow = gate();
    db.patchGate = slow.wait;
    await undo(user);
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    db.eventDown = true;
    const asked = () => calls.filter((c) => c.path.startsWith("/v1/events?")).length;
    const before = asked();
    slow.open();
    await says(/No sé si se deshizo\. Fijate en la agenda\./);
    expect(sent("DELETE")).toEqual([]);
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
  });

  it("si el suelto se editó en el medio, «Deshacer» no lo borra", async () => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    await screen.findByRole("button", { name: "Deshacer" });
    Object.assign(loose() ?? {}, { notes: "Llevar el TP" });
    await undo(user);
    await says(/Cambiaste ese evento después de moverlo/);
    expect(sent("PATCH")).toEqual([]);
    expect(loose()?.notes).toBe("Llevar el TP");
  });

  it("si las otras fechas se sacaron en otro lado, no mueve la última y lo explica", async () => {
    const user = userEvent.setup();
    const two = { ...weekly, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261227"] };
    show(two);
    db.events = [{ ...two, recurrence: [...two.recurrence, "EXDATE;VALUE=DATE:20261223"] }];
    await pick(user);
    await save(user);
    expect(await screen.findByText(/Es la única fecha que le queda/)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(sent("POST")).toEqual([]);
    expect(screen.getByLabelText("Hora")).toHaveValue("10:00");
  });

  it("si se corta la red al mover, dice que no sabe si se movió", async () => {
    const user = userEvent.setup();
    show(weekly);
    db.lost = ["MOVE"];
    await pick(user);
    await save(user);
    expect(await screen.findByText(/No sé si se movió/)).toHaveAttribute("role", "alert");
  });

  it("si «Deshacer» falla a mitad, dice que quedaron las dos", async () => {
    const user = userEvent.setup();
    show(weekly);
    await pick(user);
    await save(user);
    db.deleteDown = true;
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    expect((await screen.findAllByText(/Quedaron las dos/)).length).toBeGreaterThan(0);
    expect(db.events[0]?.recurrence).not.toContain(skipped);
    expect(loose()).toBeDefined();
  });

  it("la única fecha que le queda no se mueve sola: dice cómo hacerlo", async () => {
    const user = userEvent.setup();
    show({ ...weekly, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261220"] });
    await user.click(screen.getByRole("button", { name: "Mover" }));
    expect(screen.getByText(/Es la única fecha que le queda/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volver" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Volver" })).toHaveAccessibleDescription(
      /Es la única fecha que le queda/,
    );
    expect(screen.queryByLabelText("Cuándo")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Volver" }));
    expect(screen.getByRole("button", { name: "Mover" })).toHaveFocus();
  });

  it("si la regla no se entiende, lo dice", async () => {
    const user = userEvent.setup();
    show({ ...weekly, recurrence: ["RRULE:FREQ=CADATANTO"] });
    await user.click(screen.getByRole("button", { name: "Mover" }));
    expect(screen.getByRole("button", { name: "Volver" })).toHaveAccessibleDescription(
      /No entiendo cada cuánto se repite/,
    );
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
  });

  it("una serie de todo el día no ofrece «Mover», como un evento de todo el día", () => {
    show({ ...weekly, start_at: at(16, 0).toISOString(), duration_min: 24 * 60, all_day: true });
    expect(screen.queryByRole("button", { name: "Mover" })).toBeNull();
  });
});
