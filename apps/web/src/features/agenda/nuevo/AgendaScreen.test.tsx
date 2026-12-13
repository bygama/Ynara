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
  replace.mockReset();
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
    await user.type(
      screen.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" }),
      "dentista mañana 19 hs{Enter}",
    );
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
    expect(within(sheet).getByText("Aula Magna")).toBeInTheDocument();
    expect(within(sheet).getByText("Estudio")).toBeInTheDocument();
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
    expect(within(sheet).getByText(/El martes, de 08:00 a 09:00/)).toBeInTheDocument();
    expect(within(sheet).getByText("Sí, es parte de una serie")).toBeInTheDocument();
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
    expect(within(sheet).getByLabelText("Cuándo")).toHaveValue("2026-12-14T09:00");
    expect(within(sheet).queryByText("Eso ya pasó, ¿lo agendo igual?")).not.toBeInTheDocument();
  });

  it("cuenta nueva: un día libre, con el hilo y el «Ahora»", async () => {
    renderAgenda();
    expect(await screen.findByText("Nada agendado hoy.")).toBeInTheDocument();
    expect(screen.getByText("Un día libre")).toBeInTheDocument();
    expect(screen.getByText("Ahora")).toBeInTheDocument();
  });
});
