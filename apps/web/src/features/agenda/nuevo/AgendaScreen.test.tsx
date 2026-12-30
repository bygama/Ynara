import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TOAST_ACTION_LIFE_MS } from "@/components/kit/ToastStack";
import { type Call, emptyDb, type FakeDb, fakeApi, Providers } from "./testing";

// Domingo 13 de diciembre de 2026, 10:00. Solo se fija la fecha; los timers son reales.
const NOW = new Date(2026, 11, 13, 10, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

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

const search = vi.hoisted(() => ({ value: "" }));
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(search.value),
}));
vi.mock("@/features/chat/useStartChat", () => ({ useStartChat: () => vi.fn() }));
vi.mock("@/features/chat/autoMode", () => ({ useNewChatMode: () => "productividad" }));
// Google Calendar se ofrece o no según el estado de la cuenta (lo prueba `CalendarInvite.test`).
const invite = vi.hoisted(() => ({ value: false }));
vi.mock("./CalendarInvite", () => ({
  useCalendarInvite: () => invite.value,
  CalendarInvite: ({ suffix }: { suffix?: string }) => (
    <>
      <button type="button">traé tu Google Calendar</button>
      {suffix}
    </>
  ),
}));

vi.mock("@/features/install/components/InstallOffer", () => ({
  InstallOffer: ({ moment }: { moment: boolean }) => (moment ? <p>Oferta de instalar</p> : null),
}));

const { AgendaScreen } = await import("./AgendaScreen");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = emptyDb();
  calls.length = 0;
  search.value = "";
  invite.value = false;
  replace.mockReset();
  window.history.replaceState(null, "", "/agenda");
});
afterEach(() => {
  vi.useRealTimers();
});

const renderAgenda = () =>
  render(
    <Providers>
      <AgendaScreen />
    </Providers>,
  );

const CLASE = "0193d001-0000-4000-8000-000000000001";
function seed() {
  db.events = [
    {
      id: CLASE,
      title: "Clase de Sistemas",
      start_at: at(13, 11, 30),
      duration_min: 90,
      mode: "estudio",
      status: "confirmed",
      location: "Aula Magna",
    },
    {
      id: "0193d001-0000-4000-8000-000000000002",
      title: "Gym",
      start_at: at(14, 18, 30),
      duration_min: 60,
      mode: "bienestar",
      status: "confirmed",
      location: null,
    },
  ];
}

describe("Agenda (diseño nuevo)", () => {
  it("la tira de la semana, el hilo del día y su resumen por modo", async () => {
    seed();
    renderAgenda();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Domingo 13");
    const week = screen.getByRole("group", { name: "Semana del 13 al 19 de diciembre" });
    expect(within(week).getAllByRole("button")).toHaveLength(7);
    const hilo = await screen.findByRole("list", { name: "Lo de hoy" });
    expect(await within(hilo).findByText("Clase de Sistemas")).toBeInTheDocument();
    expect(within(week).getByRole("button", { pressed: true })).toHaveAccessibleName(
      /Domingo 13 de diciembre, con eventos/,
    );
    expect(screen.getByText("1 evento")).toBeInTheDocument();
    expect(screen.getByText("Estudio 1")).toBeInTheDocument();
    expect(screen.getByText("De 13 a 22")).toBeInTheDocument();
  });

  it("cambiar de día y de semana", async () => {
    seed();
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("button", { name: /Lunes 14 de diciembre/ }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Lunes 14");
    expect(await screen.findByText("Gym")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Semana siguiente" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Lunes 21");
    expect(await screen.findByText("Nada agendado el 21 de diciembre.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hoy" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Domingo 13");
  });

  it("alta en lenguaje natural: vista previa antes de crear y deshacer", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("dentista mañana 19 hs");
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    expect(within(sheet).getByRole("textbox", { name: "Qué" })).toHaveValue("Dentista");
    expect(within(sheet).getByText("Dentista · mañana 19 hs · 1 h")).toBeInTheDocument();
    // Nada se creó todavía.
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/v1/events",
        body: expect.objectContaining({
          title: "Dentista",
          duration_min: 60,
          start_at: expect.stringMatching(/^2026-12-14T19:00:00/),
        }),
      }),
    );
    // Lleva al día del evento.
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Lunes 14"),
    );
    // El aviso se muda de la hoja a la página cuando la hoja termina de salir.
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.path.startsWith("/v1/events/"))).toBe(
        true,
      ),
    );
  });

  it("si no entiende cuándo, lo dice al lado del campo y ofrece cargarlo a mano", async () => {
    const user = userEvent.setup();
    renderAgenda();
    const input = screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" });
    await user.type(input, "comprar pan{Enter}");
    expect(screen.getByText(/No entendí cuándo/)).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: "Cargarlo a mano" }));
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    expect(within(sheet).getByRole("textbox", { name: "Qué" })).toHaveValue("Comprar pan");
  });

  it("?evento=<id> abre la hoja en lectura; borrar espera la ventana de deshacer", async () => {
    seed();
    search.value = `evento=${CLASE}`;
    const user = userEvent.setup();
    renderAgenda();
    const sheet = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    expect(within(sheet).getByText(/^Estudio · Aula Magna/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    expect(replace).toHaveBeenCalledWith("/agenda");
    // Se oculta al instante, pero el DELETE no sale hasta que vence el aviso.
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Lo de hoy" })).queryByText("Clase de Sistemas"),
      ).not.toBeInTheDocument(),
    );
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(
      await within(screen.getByRole("list", { name: "Lo de hoy" })).findByText("Clase de Sistemas"),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  // Espera el vencimiento real del aviso (`TOAST_ACTION_LIFE_MS`, 6 s): el reloj vive
  // en el kit y es el que dispara `onExpire`.
  it("si nadie deshace, el DELETE sale al vencer el aviso y el evento no vuelve", async () => {
    // Timers falsos que igual avanzan solos (react-query sigue andando); el vencimiento
    // del aviso se adelanta a mano, sin esperar los 6 s.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW);
    seed();
    search.value = `evento=${CLASE}`;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderAgenda();
    const sheet = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS + 100);
    });
    await waitFor(() =>
      expect(calls).toContainEqual({ method: "DELETE", path: `/v1/events/${CLASE}` }),
    );
    // Pasado el borrado (y su refetch), el evento no vuelve.
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(
      within(screen.getByRole("list", { name: "Lo de hoy" })).queryByText("Clase de Sistemas"),
    ).not.toBeInTheDocument();
  });

  it("mientras llega la semana nueva, lo que se ve queda marcado como cargando", async () => {
    seed();
    const user = userEvent.setup();
    renderAgenda();
    await screen.findByText("Clase de Sistemas");
    let release: () => void = () => {};
    db.eventsGate = new Promise<void>((r) => {
      release = r;
    });
    await user.click(screen.getByRole("button", { name: "Semana anterior" }));
    // Se anuncia (`role="status"`).
    expect(await screen.findByText("Trayendo la semana…")).toHaveAttribute("role", "status");
    expect(screen.getByRole("group", { name: /Semana del/ })).toHaveAttribute("aria-busy", "true");
    expect(document.querySelector(".y-agenda-day-body")).toHaveAttribute("aria-busy", "true");
    // Sin el «Nada agendado» engañoso mientras tanto.
    expect(screen.queryByText(/Nada agendado/)).not.toBeInTheDocument();
    db.eventsGate = undefined;
    act(() => release());
    await waitFor(() => expect(screen.queryByText("Trayendo la semana…")).not.toBeInTheDocument());
    expect(screen.getByRole("group", { name: /Semana del/ })).not.toHaveAttribute("aria-busy");
  });

  it("?evento=<id> que ya no está: lo avisa y limpia el enlace", async () => {
    seed();
    search.value = "evento=0193d001-0000-4000-8000-0000000000ff";
    renderAgenda();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/agenda"));
    expect(screen.getByRole("status")).toHaveTextContent("No encontré ese evento.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("?evento=<id> de una serie abre la próxima ocurrencia, en su día", async () => {
    db.events = [
      {
        id: CLASE,
        title: "Yoga",
        start_at: at(1, 8, 0),
        duration_min: 60,
        mode: "bienestar",
        status: "confirmed",
        location: null,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
      },
    ];
    search.value = `evento=${CLASE}`;
    renderAgenda();
    const sheet = await screen.findByRole("dialog", { name: "Yoga" });
    // Hoy es domingo 13: la próxima es el martes 15.
    expect(within(sheet).getByText(/El martes, 08:00 a 09:00/)).toBeInTheDocument();
    expect(within(sheet).getByText("Los martes")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Martes 15");
  });

  it("la vista previa avisa si lo que se agenda ya pasó", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.type(
      screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }),
      "desayuno hoy a las 8 de la mañana{Enter}",
    );
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    expect(within(sheet).getByText("Eso ya pasó, ¿lo agendo igual?")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Agendar" })).toBeEnabled();
  });

  it("«Cargarlo a mano» tarde a la noche propone mañana a las 9, no una hora pasada", async () => {
    vi.setSystemTime(new Date(2026, 11, 13, 23, 30));
    const user = userEvent.setup();
    renderAgenda();
    await user.type(
      screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }),
      "comprar pan{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "Cargarlo a mano" }));
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    expect(within(sheet).getByRole("radio", { name: "Mañana" })).toBeChecked();
    expect(within(sheet).getByLabelText("Hora")).toHaveValue("9:00");
    expect(within(sheet).queryByText("Eso ya pasó, ¿lo agendo igual?")).not.toBeInTheDocument();
  });

  it("lo escrito con principio y fin conserva cuánto dura", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("taller mañana de 10 a 12");
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "Agendar" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        title: "Taller",
        duration_min: 120,
      }),
    );
  });

  it("al crear a una hora ocupada avisa, ofrece el rato libre y deja agendar igual", async () => {
    seed();
    const user = userEvent.setup();
    renderAgenda();
    await screen.findByRole("button", { name: /Clase de Sistemas/ });
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("dentista hoy 12 hs");
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    expect(await within(sheet).findByText(/^Se pisa .+ con «Clase de Sistemas»/)).toBeVisible();
    expect(within(sheet).getByRole("button", { name: "Agendar" })).toBeEnabled();
    await user.click(within(sheet).getByRole("button", { name: /^Pasarlo a las/ }));
    expect(within(sheet).queryByText(/^Se pisa/)).not.toBeInTheDocument();
  });

  const addEvent = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste(text);
    await user.keyboard("{Enter}");
    return screen.findByRole("dialog", { name: "Revisá antes de agendar" });
  };
  const posts = () => calls.filter((c) => c.method === "POST");

  it.each([
    ["se guarda", false],
    ["falla", true],
  ])("un alta lenta que %s no cierra otra hoja ni borra lo escrito: solo avisa", async (_, down) => {
    let open = () => {};
    db.createGate = new Promise<void>((r) => {
      open = r;
    });
    db.createDown = down;
    const user = userEvent.setup();
    renderAgenda();
    const first = await addEvent(user, "dentista mañana 19 hs");
    await user.click(within(first).getByRole("button", { name: "Agendar" }));
    await user.click(within(first).getByRole("button", { name: "Cancelar" }));
    const field = screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" });
    await user.clear(field);
    const second = await addEvent(user, "gimnasio el jueves 20 hs");
    open();
    const said = down ? /^No pude agendarlo/ : "Agendado mañana 19 hs.";
    expect((await screen.findAllByText(said)).length).toBeGreaterThan(0);
    expect(second).toHaveAttribute("open");
    expect(within(second).getByRole("textbox", { name: "Qué" })).toHaveValue("Gimnasio");
    expect(field).toHaveValue("gimnasio el jueves 20 hs");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Domingo 13");
  });

  it("con un alta que no contesta, la hoja siguiente se guarda igual", async () => {
    db.createGate = new Promise<void>(() => {});
    const user = userEvent.setup();
    renderAgenda();
    const first = await addEvent(user, "dentista mañana 19 hs");
    await user.click(within(first).getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await user.click(within(first).getByRole("button", { name: "Cerrar" }));
    await user.clear(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    const second = await addEvent(user, "gimnasio el jueves 20 hs");
    db.createGate = undefined;
    await user.click(within(second).getByRole("button", { name: "Agendar" }));
    expect((await screen.findAllByText(/^Agendado el jueves/)).length).toBeGreaterThan(0);
    expect(posts()).toHaveLength(2);
  });

  it("si no se pudo deshacer el alta, lo dice", async () => {
    db.deleteDown = true;
    const user = userEvent.setup();
    renderAgenda();
    const sheet = await addEvent(user, "dentista mañana 19 hs");
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    expect(await screen.findAllByText("No pude deshacerlo.")).not.toHaveLength(0);
  });

  it("una serie que termina antes de empezar no se guarda: lo dice en la repetición", async () => {
    const user = userEvent.setup();
    renderAgenda();
    const sheet = await addEvent(user, "dentista mañana 19 hs");
    const more = within(sheet).getByRole("button", { name: "Más opciones" });
    await user.click(more);
    await user.click(within(sheet).getByRole("radio", { name: "Todos los días" }));
    await user.click(within(sheet).getByRole("radio", { name: "Hasta un día" }));
    // Cerradas, el error no se vería: se abren solas.
    await user.click(more);
    await user.type(within(sheet).getByLabelText("Cuándo"), "el 15/3/2027");
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    const repeats = within(sheet).getByRole("radio", { name: "Todos los días" });
    const field = repeats.closest(".y-field");
    expect(field).toHaveTextContent(/«Hasta cuándo» queda antes de la primera fecha/);
    await waitFor(() => expect(field).toContainElement(document.activeElement as HTMLElement));
    expect(within(sheet).queryByText("Falta la hora.")).toBeNull();
    expect(posts()).toEqual([]);
    await user.click(within(sheet).getByRole("radio", { name: "Siempre" }));
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it("si lo escrito en «Cuándo» no se entiende, no se guarda con la hora de antes", async () => {
    const user = userEvent.setup();
    renderAgenda();
    const sheet = await addEvent(user, "dentista mañana 19 hs");
    const when = within(sheet).getByLabelText("Cuándo");
    await user.type(when, "cuando pueda");
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(when).toHaveFocus());
    expect(when).toBeInvalid();
    expect(posts()).toEqual([]);
    await user.clear(when);
    await user.type(when, "el martes a las 9");
    expect(when).toBeValid();
    await user.click(within(sheet).getByRole("button", { name: "Agendar" }));
    await waitFor(() =>
      expect(posts()[0]?.body).toMatchObject({
        start_at: expect.stringMatching(/^2026-12-15T09:00:00/),
      }),
    );
  });

  it("si se repite, no ofrece pasarlo a un día que no es de la regla", async () => {
    seed();
    // El lunes entero ocupado, de 8 a 22; el martes, libre.
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000009",
        title: "Congreso",
        start_at: at(14, 8),
        duration_min: 14 * 60,
        mode: null,
        status: "confirmed",
        location: null,
      },
    ];
    const user = userEvent.setup();
    renderAgenda();
    const sheet = await addEvent(user, "dentista mañana 12 hs");
    expect(await within(sheet).findByRole("button", { name: /^Pasarlo/ })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Más opciones" }));
    await user.click(within(sheet).getByRole("radio", { name: "Elegir días" }));
    expect(within(sheet).getByText(/^Se pisa .+ con «Congreso»/)).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /^Pasarlo/ })).toBeNull();
  });

  it("no se pisa con un evento que se está borrando, y al borrarlo el foco queda en el hilo", async () => {
    seed();
    db.events.push({
      id: "0193d001-0000-4000-8000-000000000003",
      title: "Cena",
      start_at: at(13, 21),
      duration_min: 60,
      mode: null,
      status: "confirmed",
      location: null,
    });
    const user = userEvent.setup();
    renderAgenda();
    await user.click(await screen.findByRole("button", { name: /Clase de Sistemas/ }));
    const open = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    await user.click(within(open).getByRole("button", { name: "Borrar" }));
    const hilo = screen.getByRole("list", { name: "Lo de hoy" });
    await waitFor(() => expect(hilo).toContainElement(document.activeElement as HTMLElement));
    const sheet = await addEvent(user, "dentista hoy 12 hs");
    await within(sheet).findByText(/^Dentista · hoy 12 hs/);
    // Con la agenda ya traída: con la cena sí se pisa.
    const when = within(sheet).getByLabelText("Cuándo");
    await user.type(when, "hoy a las 21");
    expect(await within(sheet).findByText(/^Se pisa .+ con «Cena»/)).toBeInTheDocument();
    await user.clear(when);
    await user.type(when, "hoy a las 12");
    expect(within(sheet).queryByText(/^Se pisa/)).toBeNull();
  });

  it("al borrar solo una fecha, el foco sigue en la pantalla", async () => {
    seed();
    const [clase] = db.events;
    if (!clase) throw new Error("seed");
    clase.recurrence = ["RRULE:FREQ=DAILY"];
    clase.time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    db.reminders = [pill];
    const user = userEvent.setup();
    renderAgenda();
    const hilo = await screen.findByRole("list", { name: "Lo de hoy" });
    await user.click(await within(hilo).findByRole("button", { name: /Clase de Sistemas/ }));
    const open = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    await user.click(within(open).getByRole("button", { name: "Borrar" }));
    await user.click(within(open).getByRole("button", { name: /Solo esta fecha/ }));
    await waitFor(() => expect(within(hilo).queryByText("Clase de Sistemas")).toBeNull());
    await waitFor(() => expect(hilo).toContainElement(document.activeElement as HTMLElement));
  });

  it("?evento=<id> lejos de lo que se trajo: lo pide solo y abre su hoja, en su día", async () => {
    db.events = [
      {
        id: CLASE,
        title: "Congreso",
        start_at: new Date(2027, 5, 10, 9, 0).toISOString(),
        duration_min: 60,
        mode: null,
        status: "confirmed",
        location: null,
      },
    ];
    search.value = `evento=${CLASE}`;
    renderAgenda();
    expect(await screen.findByRole("dialog", { name: "Congreso" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Jueves 10");
    expect(calls).toContainEqual({ method: "GET", path: `/v1/events/${CLASE}` });
  });

  it("?evento=<id> sin conexión no dice que no está: avisa y deja reintentar", async () => {
    seed();
    db.eventDown = true;
    search.value = `evento=${CLASE}`;
    const user = userEvent.setup();
    renderAgenda();
    expect((await screen.findAllByText(/^No pude abrir ese evento/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("No encontré ese evento.")).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/agenda");
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(replace).toHaveBeenLastCalledWith(`/agenda?evento=${CLASE}`);
  });

  it("si los recordatorios no llegan, lo dice en vez de «nada agendado», y reintenta", async () => {
    db.remindersDown = true;
    const user = userEvent.setup();
    renderAgenda();
    expect(await screen.findByText("No pude traer tus recordatorios.")).toBeInTheDocument();
    expect(screen.queryByText(/Nada agendado/)).not.toBeInTheDocument();
    db.remindersDown = false;
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("Nada agendado hoy.")).toBeInTheDocument();
  });

  const pill = {
    id: "0193f040-0000-7000-8000-000000000001",
    text: "Tomar la pastilla",
    remind_at: at(13, 20),
    status: "pending" as const,
    recurrence: "RRULE:FREQ=DAILY",
  };

  it("los recordatorios están en Semana y en Mes, y entonces no dice «nada agendado»", async () => {
    db.reminders = [pill];
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    const block = await screen.findByRole("button", { name: /Tomar la pastilla/ });
    expect(block).toHaveTextContent("20:00, recordatorio");
    expect(screen.queryByText(/Nada agendado/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Mes" }));
    // Uno por día desde el 13 hasta el final de la grilla, el 3 de enero.
    expect(
      await screen.findAllByRole("button", { name: /^Tomar la pastilla, recordatorio/ }),
    ).toHaveLength(22);
    expect(
      screen.getByRole("button", { name: "Lunes 14 de diciembre, 1 recordatorio" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getAllByRole("button", { name: /^Tomar la pastilla, recordatorio/ })[0] as HTMLElement,
    );
    expect(await screen.findByRole("dialog", { name: "Tomar la pastilla" })).toBeInTheDocument();
  });

  it("«Recordame…» en el campo abre el formulario de un recordatorio y lo crea", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("recordame pagar la luz mañana a las 10");
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "Nuevo recordatorio" });
    expect(within(sheet).getByLabelText("Qué")).toHaveValue("Pagar la luz");
    expect(screen.queryByText("Oferta de instalar")).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: "/v1/reminders",
        body: { text: "Pagar la luz", remind_at: expect.stringMatching(/^2026-12-14T10:00:00/) },
      }),
    );
    expect(await screen.findAllByText("Recordatorio para mañana 10 hs.")).not.toHaveLength(0);
    expect(screen.getByText("Oferta de instalar")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Nuevo recordatorio" })).not.toBeInTheDocument(),
    );
  });

  it("editar un recordatorio que se repite cambia la serie, solo con lo que cambió", async () => {
    db.reminders = [pill];
    const user = userEvent.setup();
    renderAgenda();
    await user.click(await screen.findByRole("button", { name: /^Tomar la pastilla/ }));
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    const sheet = screen.getByRole("dialog", { name: "Editar recordatorio" });
    expect(within(sheet).getByText(/todas las fechas de la serie/)).toBeInTheDocument();
    const text = within(sheet).getByLabelText("Qué");
    await user.clear(text);
    await user.click(text);
    await user.paste("Tomar la vitamina");
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: `/v1/reminders/${pill.id}`,
        body: { text: "Tomar la vitamina" },
      }),
    );
  });

  const water = {
    id: "0193f040-0000-7000-8000-000000000002",
    text: "Regar",
    remind_at: at(13, 8),
  };
  const moveToTomorrow = async (user: ReturnType<typeof userEvent.setup>) => {
    renderAgenda();
    await user.click(await screen.findByRole("button", { name: /^Regar/ }));
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    const sheet = screen.getByRole("dialog", { name: "Editar recordatorio" });
    await user.click(within(sheet).getByRole("radio", { name: "Mañana" }));
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
  };
  const sent = () => calls.filter((c) => c.method === "PATCH" || c.method === "POST");

  it("uno ya hecho que se pasa para adelante vuelve a estar pendiente, y se deshace entero", async () => {
    db.reminders = [{ ...water, status: "done" }];
    await moveToTomorrow(userEvent.setup());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((c) => c.body)).toEqual([
      { remind_at: expect.stringMatching(/^2026-12-14T08:00:00/), status: "pending" },
      { remind_at: water.remind_at, status: "done" },
    ]);
  });

  it("deshacer el cambio de uno que ya sonó no lo hace sonar otra vez", async () => {
    db.reminders = [{ ...water, status: "sent" }];
    await moveToTomorrow(userEvent.setup());
    await waitFor(() => expect(sent()).toHaveLength(2));
    // Por PATCH volvería a quedar pendiente con una hora vencida, y sonaría.
    expect(sent()[1]).toMatchObject({
      path: `/v1/reminders/${water.id}/postpone`,
      body: { occurrence_at: expect.stringMatching(/^2026-12-14T08:00:00/) },
    });
    await waitFor(() => expect(db.reminders[0]).toMatchObject({ status: "sent" }));
    expect(new Date(db.reminders[0]?.remind_at ?? "").toISOString()).toBe(water.remind_at);
  });

  it("deshacer el cambio de una serie que ya sonó la devuelve entera, no un solo día", async () => {
    db.reminders = [{ ...water, status: "sent", recurrence: "RRULE:FREQ=DAILY" }];
    await moveToTomorrow(userEvent.setup());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual({
      method: "PATCH",
      path: `/v1/reminders/${water.id}`,
      body: { remind_at: water.remind_at },
    });
  });

  it("un recordatorio no se guarda si la repetición termina antes o no se entiende cuándo", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("recordame pagar la luz mañana a las 10");
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "Nuevo recordatorio" });
    const save = () => user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    const when = within(sheet).getByLabelText("Cuándo");
    await user.type(when, "cuando pueda");
    await save();
    expect(when).toBeInvalid();
    await user.clear(when);
    await user.click(within(sheet).getByRole("radio", { name: "Todos los días" }));
    await user.click(within(sheet).getByRole("radio", { name: "Hasta un día" }));
    await user.type(when, "el 15/3/2027");
    await save();
    expect(
      within(sheet).getByRole("radio", { name: "Todos los días" }).closest(".y-field"),
    ).toHaveTextContent(/«Hasta cuándo» queda antes/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("un recordatorio a una hora que ya pasó no se guarda", async () => {
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }));
    await user.paste("recordame el gas hoy a las 8 de la mañana");
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "Nuevo recordatorio" });
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    expect(within(sheet).getByText("Esa hora ya pasó. Elegí otra.")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("clic derecho en un evento: lo abre directo en editar", async () => {
    seed();
    const user = userEvent.setup();
    renderAgenda();
    const row = await screen.findByRole("button", { name: /Clase de Sistemas/ });
    await user.pointer({ keys: "[MouseRight]", target: row });
    const menu = await screen.findByRole("menu", { name: "Acciones de Clase de Sistemas" });
    await user.click(within(menu).getByRole("menuitem", { name: "Editar" }));
    expect(await screen.findByRole("dialog", { name: "Editar evento" })).toBeInTheDocument();
  });

  it("clic derecho en una serie: «Mover» abre directo solo esa fecha, sin «Duplicar»", async () => {
    seed();
    db.events = db.events.map((e) => ({
      ...e,
      recurrence: ["RRULE:FREQ=WEEKLY"],
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }));
    const user = userEvent.setup();
    renderAgenda();
    // También está la de la semana que viene, en «Lo que viene».
    const [row] = await screen.findAllByRole("button", { name: /Clase de Sistemas/ });
    await user.pointer({ keys: "[MouseRight]", target: row as HTMLElement });
    const menu = await screen.findByRole("menu", { name: "Acciones de Clase de Sistemas" });
    expect(within(menu).queryByRole("menuitem", { name: "Duplicar" })).toBeNull();
    await user.click(within(menu).getByRole("menuitem", { name: "Mover" }));
    expect(await screen.findByRole("dialog", { name: "Mover solo esta fecha" })).toBeVisible();
    expect(screen.getByLabelText("Cuándo")).toBeInTheDocument();
  });

  it("en el celular, tocar un día del mes muestra lo suyo debajo sin salir del mes", async () => {
    seed();
    search.value = "vista=mes";
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...real(query),
      matches: query === "(max-width: 56.24rem)",
    })) as typeof window.matchMedia;
    const user = userEvent.setup();
    renderAgenda();
    await user.click(
      await screen.findByRole("button", { name: /^Lunes 14 de diciembre, 1 evento/ }),
    );
    const hilo = await screen.findByRole("list", { name: "Lo de mañana" });
    expect(within(hilo).getByText("Gym")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Mes" })).toBeChecked();
    window.matchMedia = real;
  });

  it("«Nuevo evento» está también en Semana y Mes", async () => {
    search.value = "vista=mes";
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("button", { name: "Nuevo evento" }));
    expect(await screen.findByRole("dialog", { name: "Revisá antes de agendar" })).toBeVisible();
  });

  it("cuenta nueva: el día vacío se dice una vez, con el hilo y el «Ahora»", async () => {
    renderAgenda();
    expect(await screen.findByText("Nada agendado hoy.")).toBeInTheDocument();
    // El resumen no repite el vacío.
    expect(screen.queryByText("Un día libre")).not.toBeInTheDocument();
    expect(screen.getByText("Ahora")).toBeInTheDocument();
    // La columna del costado no queda vacía: algo para tocar.
    const ideas = screen.getByRole("list", { name: "Para empezar" });
    await userEvent.click(within(ideas).getByRole("button", { name: /Un recordatorio/ }));
    expect(await screen.findByRole("dialog", { name: "Nuevo recordatorio" })).toBeInTheDocument();
  });

  it("con algo por venir, el costado no propone por dónde empezar", async () => {
    db.reminders = [
      {
        id: "0193f040-0000-7000-8000-000000000009",
        text: "Pagar la luz",
        remind_at: at(20, 10),
        status: "pending",
        recurrence: null,
      },
    ];
    renderAgenda();
    expect(await screen.findByText("Nada agendado hoy.")).toBeInTheDocument();
    expect(screen.queryByText("Para empezar")).not.toBeInTheDocument();
  });

  it("agenda vacía y Google sin conectar: ofrece traerlo, sin quitarle el lugar al campo", async () => {
    invite.value = true;
    const { unmount } = renderAgenda();
    expect(await screen.findByText("Nada agendado hoy.")).toBeInTheDocument();
    // Un enlace dentro de la frase: secundaria al campo de alta.
    expect(
      screen.getByText(
        (_, el) => el?.textContent === "Escribilo acá abajo o traé tu Google Calendar.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "traé tu Google Calendar" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" })).toBeVisible();
    unmount();
    // Con algo en la agenda, un día libre no insiste con Google.
    seed();
    renderAgenda();
    await userEvent.click(await screen.findByRole("button", { name: /16 de diciembre/ }));
    expect(await screen.findByText("Escribilo acá abajo y lo sumo.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "traé tu Google Calendar" })).toBeNull();
  });
});

// Las vistas de grilla (DESIGN.md §8): Semana y Mes. Hoy es el domingo 13: su semana va
// del lunes 7 al domingo 13 y el mes arranca en la grilla el lunes 30 de noviembre.
describe("Agenda en grilla: Día, Semana y Mes", () => {
  const VIAJE = "0193d001-0000-4000-8000-000000000010";
  const DENTISTA = "0193d002-0000-4000-8000-000000000001";
  function seedGrid() {
    seed();
    db.events.push(
      {
        id: VIAJE,
        title: "Viaje a Córdoba",
        start_at: at(12, 0),
        duration_min: 2 * 24 * 60,
        all_day: true,
        mode: "vida",
        status: "confirmed",
        location: null,
      },
      {
        id: DENTISTA,
        title: "Dentista",
        start_at: at(12, 17, 30),
        duration_min: 45,
        mode: null,
        status: "confirmed",
        location: null,
        source: "google",
      } as (typeof db.events)[number],
    );
  }
  const title = () => screen.getByRole("heading", { level: 1 });

  it.each(["semana", "mes"])("al borrar un evento en %s el foco sigue en la grilla", async (v) => {
    seed();
    search.value = `vista=${v}`;
    const user = userEvent.setup();
    renderAgenda();
    const [event] = await screen.findAllByRole("button", { name: /Clase de Sistemas/ });
    if (!event) throw new Error("sin evento");
    await user.click(event);
    const sheet = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement?.className).toMatch(/y-agenda-(wk-head|mo-day)/),
    );
  });

  it("entra en la vista de la dirección: ?vista=mes", async () => {
    seed();
    search.value = "vista=mes";
    renderAgenda();
    expect(title()).toHaveTextContent("Diciembre 2026");
    expect(screen.getByRole("radio", { name: "Mes" })).toHaveAttribute("aria-checked", "true");
    const grid = screen.getByRole("grid", { name: "Diciembre 2026" });
    // La cabecera y las cinco semanas que tocan diciembre: ninguna fila entera de enero.
    expect(within(grid).getAllByRole("row")).toHaveLength(6);
    expect(
      within(grid).queryByRole("button", { name: /^Lunes 4 de enero/ }),
    ).not.toBeInTheDocument();
    // Semana y Mes no tienen campo propio: el alta en lenguaje natural es de Día.
    expect(
      screen.queryByRole("textbox", { name: "Sumar un evento: qué y cuándo" }),
    ).not.toBeInTheDocument();
    const today = await within(grid).findByRole("button", {
      name: "Domingo 13 de diciembre, 1 evento",
    });
    expect(today).toHaveAttribute("aria-current", "date");
    expect(today).toHaveAttribute("tabindex", "0");
    expect(within(grid).getByText("Clase de Sistemas")).toBeInTheDocument();
    // La tira y el resumen son de la vista Día.
    expect(screen.queryByRole("group", { name: /Semana del/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Tu día")).not.toBeInTheDocument();
  });

  it("cambiar de vista cambia la dirección y conserva el día elegido", async () => {
    seed();
    const user = userEvent.setup();
    renderAgenda();
    await user.click(screen.getByRole("button", { name: /Lunes 14 de diciembre/ }));
    await user.click(screen.getByRole("radio", { name: "Mes" }));
    expect(window.location.search).toBe("?vista=mes");
    expect(title()).toHaveTextContent("Diciembre 2026");
    expect(screen.getByRole("button", { name: /^Lunes 14 de diciembre/ })).toHaveAttribute(
      "tabindex",
      "0",
    );
    await user.click(screen.getByRole("radio", { name: "Semana" }));
    expect(window.location.search).toBe("?vista=semana");
    expect(title()).toHaveTextContent("14 al 20 de diciembre");
    expect(await screen.findByRole("button", { name: /Gym/ })).toBeInTheDocument();
    // La semana que cruza de año se ve corta (entra en dos renglones en el celular) y se
    // oye entera.
    await user.click(screen.getByRole("button", { name: "Semana siguiente" }));
    await user.click(screen.getByRole("button", { name: "Semana siguiente" }));
    expect(title()).toHaveAccessibleName("28 de diciembre al 3 de enero de 2027");
    // (`getByText` normaliza los espacios: el duro se mira en el texto tal cual.)
    const short = within(title()).getByText("28 dic al 3 ene 2027");
    expect(short).toHaveAttribute("aria-hidden");
    expect(short.textContent).toBe("28\u00a0dic al 3\u00a0ene 2027");
    await user.click(screen.getByRole("button", { name: "Semana anterior" }));
    await user.click(screen.getByRole("button", { name: "Semana anterior" }));
    await user.click(screen.getByRole("radio", { name: "Día" }));
    expect(window.location.search).toBe("");
    expect(title()).toHaveTextContent("Lunes 14");
  });

  it("en Mes las flechas mueven un mes y «Hoy» vuelve", async () => {
    seed();
    search.value = "vista=mes";
    const user = userEvent.setup();
    renderAgenda();
    expect(screen.getByRole("button", { name: "Hoy" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Mes siguiente" }));
    expect(title()).toHaveTextContent("Enero 2027");
    expect(screen.getByRole("grid", { name: "Enero 2027" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mes anterior" }));
    await user.click(screen.getByRole("button", { name: "Mes anterior" }));
    expect(title()).toHaveTextContent("Noviembre 2026");
    await user.click(screen.getByRole("button", { name: "Hoy" }));
    expect(title()).toHaveTextContent("Diciembre 2026");
  });

  it("tocar un día del mes lo abre en la vista Día", async () => {
    seed();
    search.value = "vista=mes";
    const user = userEvent.setup();
    renderAgenda();
    await user.click(await screen.findByRole("button", { name: /^Lunes 14 de diciembre/ }));
    expect(title()).toHaveTextContent("Lunes 14");
    expect(window.location.search).toBe("");
    expect(await screen.findByRole("list", { name: "Lo de mañana" })).toHaveTextContent("Gym");
  });

  it("el mes con teclado: una parada de Tab, flechas, Re Pág / Av Pág y Enter", async () => {
    seed();
    search.value = "vista=mes";
    const user = userEvent.setup();
    renderAgenda();
    const grid = screen.getByRole("grid", { name: "Diciembre 2026" });
    const tabbable = within(grid)
      .getAllByRole("button")
      .filter((b) => b.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    tabbable[0]?.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName(/^Lunes 14 de diciembre/);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAccessibleName(/^Lunes 21 de diciembre/);
    await user.keyboard("{PageDown}");
    expect(title()).toHaveTextContent("Enero 2027");
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Jueves 21 de enero/));
    await user.keyboard("{Enter}");
    expect(title()).toHaveTextContent("Jueves 21");
    // El foco no se pierde en el cuerpo: queda en el día marcado de la tira.
    await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-pressed", "true"));
    expect(document.activeElement).toHaveAccessibleName(/^Jueves 21 de enero/);
  });

  it("Enter en la cabecera de un día de la semana lo abre en Día, con el foco en la tira", async () => {
    seed();
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    const head = await screen.findByRole("button", { name: /^Viernes 11 de diciembre/ });
    head.focus();
    await user.keyboard("{Enter}");
    expect(title()).toHaveTextContent("Viernes 11");
    await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-pressed", "true"));
    expect(document.activeElement).toHaveAccessibleName(/^Viernes 11 de diciembre/);
  });

  it("la semana con teclado: de la cabecera del día a sus eventos, Enter abre la hoja", async () => {
    seed();
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    expect(title()).toHaveTextContent("7 al 13 de diciembre");
    const head = await screen.findByRole("button", { name: "Domingo 13 de diciembre, 1 evento" });
    expect(head).toHaveAttribute("aria-current", "date");
    expect(head).toHaveAttribute("tabindex", "0");
    head.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAccessibleName(/Clase de Sistemas/);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toHaveAccessibleName(/^Sábado 12 de diciembre/);
    await user.keyboard("{ArrowRight}{ArrowDown}");
    // Al final de la columna la flecha no se va a ningún lado (ni scrollea la caja).
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAccessibleName(/Clase de Sistemas/);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Clase de Sistemas" })).toBeInTheDocument();
  });

  it("lo de días enteros: fila de arriba en Semana, primero en Mes y al tope del hilo", async () => {
    seedGrid();
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    const allDay = await screen.findByRole("list", { name: "Todo el día" });
    expect(within(allDay).getByRole("button", { name: /Viaje a Córdoba/ })).toHaveTextContent(
      "Del 12 al 13 de diciembre",
    );
    await user.click(screen.getByRole("radio", { name: "Mes" }));
    const cell = screen
      .getByRole("button", { name: "Domingo 13 de diciembre, 2 eventos" })
      .closest("td") as HTMLElement;
    expect(
      within(cell)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Viaje a Córdoba", "Clase de Sistemas"]);
    await user.click(screen.getByRole("radio", { name: "Día" }));
    const hilo = await screen.findByRole("list", { name: "Lo de hoy" });
    const rows = within(hilo).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Viaje a Córdoba");
    expect(rows[0]).toHaveTextContent("Del 12 al 13 de diciembre");
    await user.click(rows[0] as HTMLElement);
    const sheet = await screen.findByRole("dialog", { name: "Viaje a Córdoba" });
    expect(within(sheet).getByText("De ayer a hoy, todo el día")).toBeInTheDocument();
    expect(within(sheet).getByText(/2 días/)).toBeInTheDocument();
  });

  it("un evento de Google en la grilla lleva su marca y no se puede borrar", async () => {
    seedGrid();
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    const block = await screen.findByRole("button", { name: /Dentista, de Google Calendar/ });
    await user.click(block);
    const sheet = await screen.findByRole("dialog", { name: "Dentista" });
    expect(within(sheet).queryByRole("button", { name: /Borrar/ })).not.toBeInTheDocument();
  });

  it("en el celular, la lista de la semana de hoy arranca en hoy", async () => {
    seed();
    search.value = "vista=semana";
    renderAgenda();
    await screen.findByRole("button", { name: /Clase de Sistemas/ });
    // Los días que ya pasaron quedan fuera de la lista (sus cabeceras siguen arriba).
    const day = (name: string) => screen.getByRole("heading", { name }).closest("li");
    expect(day("Lunes 7 de diciembre")).toHaveClass("is-before");
    expect(day("Domingo 13 de diciembre")).not.toHaveClass("is-before");
  });

  it("tocar un hueco de la semana propone un evento ese día", async () => {
    seed();
    search.value = "vista=semana";
    const user = userEvent.setup();
    renderAgenda();
    await user.click(
      await screen.findByRole("button", { name: "Sumar un evento el miércoles 9 de diciembre" }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Revisá antes de agendar" });
    // Sin puntero que diga la hora (un lector de pantalla), las 9.
    expect(within(sheet).getByRole("button", { name: "El 9 de diciembre" })).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Hora")).toHaveValue("9:00");
  });

  it("vacío, error y reintentar, también en grilla", async () => {
    search.value = "vista=semana";
    const user = userEvent.setup();
    const { unmount } = renderAgenda();
    expect(await screen.findByText("Nada agendado esta semana.")).toBeInTheDocument();
    // En el marco invita a tocar un hueco; en el celular (una lista, sin huecos), no.
    expect(screen.getByText(/Tocá un hueco o/)).toHaveClass("y-agenda-frame-only");
    // La acción se puede tocar en los dos.
    expect(screen.getByRole("button", { name: "Agendá algo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "traé tu Google Calendar" })).toBeNull();
    unmount();
    // Google sin conectar: la línea de estado también lo ofrece.
    invite.value = true;
    const second = renderAgenda();
    expect(await screen.findByRole("button", { name: "traé tu Google Calendar" })).toBeVisible();
    second.unmount();
    invite.value = false;
    db.eventsDown = true;
    search.value = "vista=mes";
    renderAgenda();
    const alert = (await screen.findByText("No pude traer tu agenda.")).closest(
      '[role="alert"]',
    ) as HTMLElement;
    expect(alert).toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    db.eventsDown = false;
    seed();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByRole("grid", { name: "Diciembre 2026" })).toBeInTheDocument();
    expect(await screen.findByText("Clase de Sistemas")).toBeInTheDocument();
  });
});
