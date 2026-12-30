import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameSlotsContext } from "@/components/frame/FrameContext";
import {
  type Call,
  emptyDb,
  type FakeDb,
  fakeApi,
  Providers,
} from "@/features/agenda/nuevo/testing";
import { isoLocal } from "@/features/agenda/nuevo/time";
import { ABOUT_PATH, useAboutLaterStore } from "@/features/onboarding/aboutLater";
import { useUserStore } from "@/stores/user";

// Domingo 13 de diciembre de 2026, 10:00. Solo se fija la fecha; los timers son reales.
const NOW = new Date(2026, 11, 13, 10, 0);
const at = (h: number, m = 0, d = 13) => new Date(2026, 11, d, h, m).toISOString();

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
  usePathname: () => "/hoy",
  useSearchParams: () => new URLSearchParams(search.value),
}));
const startChat = vi.fn();
vi.mock("@/features/chat/useStartChat", () => ({ useStartChat: () => startChat }));
const chatMode = vi.hoisted(() => ({ value: "productividad" }));
vi.mock("@/features/chat/autoMode", () => ({ useNewChatMode: () => chatMode.value }));

const { HoyScreen } = await import("./HoyScreen");
const { NoAnswerError } = await import("@ynara/core/features/today");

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
  chatMode.value = "productividad";
  replace.mockReset();
  startChat.mockReset();
  useUserStore.setState({ displayName: "Mateo" });
});
afterEach(() => {
  vi.useRealTimers();
});

const taskId = (n: number) => `0193c001-0000-4000-8000-00000000000${n}`;

const renderHoy = () =>
  render(
    <Providers>
      <HoyScreen />
    </Providers>,
  );

function seed() {
  db.events = [
    {
      id: "0193d001-0000-4000-8000-000000000001",
      title: "Clase de Sistemas",
      start_at: at(11, 30),
      duration_min: 90,
      mode: "estudio",
      status: "confirmed",
      location: "Aula Magna",
    },
  ];
  db.reminders = [
    {
      id: "0193f040-0000-7000-8000-000000000001",
      text: "Llamar a Sofi",
      remind_at: at(18),
      status: "pending",
    },
  ];
  db.tasks = [
    {
      id: "0193c001-0000-4000-8000-000000000001",
      title: "Revisar briefs",
      status: "pending",
      scheduled_at: at(16),
      duration_min: null,
      mode: null,
      priority: "normal",
    },
    {
      id: "0193c001-0000-4000-8000-000000000002",
      title: "Entregar el informe",
      status: "pending",
      scheduled_at: null,
      duration_min: null,
      mode: "productividad",
      priority: "alta",
    },
    {
      id: "0193c001-0000-4000-8000-000000000003",
      title: "Comprar el regalo",
      status: "pending",
      scheduled_at: at(9, 0, 15),
      duration_min: null,
      mode: "vida",
      priority: "normal",
    },
  ];
  db.suggestions = [
    {
      id: "0193c002-0000-4000-8000-000000000001",
      title: "Bloque de foco",
      why: "Mañana entregás el informe",
      // Ligada a un pendiente (sin modo, como «Preparate para X»): bloquea un rato.
      mode: null,
    },
  ];
  db.recap = {
    pending: true,
    date: NOW.toISOString(),
    headline: "Un día de foco.",
    highlights: ["Cerraste el mail"],
  };
}

describe("Hoy (diseño nuevo)", () => {
  it("saluda, muestra lo próximo con su cuenta regresiva y el hilo con eventos y recordatorios", async () => {
    seed();
    renderHoy();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/Buen.día, Mateo\./);
    const next = await screen.findByRole("button", { name: /Lo próximo/ });
    expect(next).toHaveTextContent("En 1 h 30 min");
    expect(next).toHaveTextContent("Clase de Sistemas");
    // El tinte es el del modo del evento (estudio), no el del modo activo.
    expect(next.style.getPropertyValue("--tint")).toBe("var(--tint-estudio)");
    const hilo = screen.getByRole("list", { name: "Tu día" });
    await within(hilo).findByText("Llamar a Sofi");
    expect(within(hilo).getByText("Aula Magna")).toBeInTheDocument();
    expect(within(hilo).getByText("Ahora")).toBeInTheDocument();
  });

  it("mientras llegan los pendientes, un esqueleto con el alto de las filas y el aviso para el lector", async () => {
    seed();
    renderHoy();
    const busy = screen.getByText("Trayendo tus pendientes…").closest("[aria-busy]");
    expect(busy?.querySelectorAll(".y-skels-item")).toHaveLength(3);
    // Al llegar, el esqueleto se va y quedan los pendientes.
    expect(await screen.findByText("Entregar el informe")).toBeInTheDocument();
    expect(screen.queryByText("Trayendo tus pendientes…")).not.toBeInTheDocument();
  });

  it("hoy, «Lo próximo» dice la hora y el lugar abajo de la cuenta regresiva", async () => {
    seed();
    renderHoy();
    const next = await screen.findByRole("button", { name: /Lo próximo/ });
    expect(next.querySelector("small")).toHaveTextContent(/^11:30 · Aula Magna$/);
  });

  it("otro día, «Lo próximo» no repite abajo el día y la hora que ya dice arriba", async () => {
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000002",
        title: "Reunión con cátedra",
        start_at: at(16, 0, 14),
        duration_min: 60,
        mode: null,
        status: "confirmed",
        location: "Aula 3",
      },
    ];
    renderHoy();
    const next = await screen.findByRole("button", { name: /Lo próximo/ });
    expect(next).toHaveTextContent("Mañana 16 hs");
    expect(next.querySelector("small")).toHaveTextContent(/^Aula 3$/);
  });

  it("otro día y sin lugar, «Lo próximo» no deja una línea vacía", async () => {
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000003",
        title: "Turno médico",
        start_at: at(9, 0, 14),
        duration_min: 30,
        mode: null,
        status: "confirmed",
        location: null,
      },
    ];
    renderHoy();
    const next = await screen.findByRole("button", { name: /Lo próximo/ });
    expect(next).toHaveTextContent("Turno médico");
    expect(next.querySelector("small")).toBeNull();
  });

  it("la sugerencia va en el «Ahora» con su porqué y aceptarla bloquea el rato libre", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    expect(await screen.findByText("Bloque de foco")).toBeInTheDocument();
    expect(screen.getByText(/Mañana entregás el informe/)).toBeInTheDocument();
    // 10:00 → con aire, 10:30; la clase ocupa 11:30–13:00: la hora libre es 10:30–11:30.
    await user.click(screen.getByRole("button", { name: "Bloquear de 10:30 a 11:30" }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: "POST",
          path: "/v1/events",
          body: expect.objectContaining({ title: "Bloque de foco", duration_min: 60 }),
        }),
      ),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Bloqueado hoy 10:30 hs.");
  });

  it("la sugerencia se va recién cuando el evento existe: si falla queda, si se deshace vuelve", async () => {
    seed();
    db.createDown = true;
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: "Bloquear de 10:30 a 11:30" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("No pude bloquearlo."));
    // El porqué es solo de la sugerencia (el evento creado lleva el mismo título).
    const why = /Mañana entregás el informe/;
    expect(screen.getByText(why)).toBeInTheDocument();

    db.createDown = false;
    await user.click(screen.getByRole("button", { name: "Bloquear de 10:30 a 11:30" }));
    await waitFor(() => expect(screen.queryByText(why)).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(await screen.findByText(why)).toBeInTheDocument();
  });

  it("el rincón no repite la sugerencia ni el resumen; dos toques en el «Ahora» crean un solo evento", async () => {
    seed();
    // El rincón del marco: un hueco donde `FrameSlot` dibuja.
    const corner = document.createElement("div");
    document.body.append(corner);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner, stack: null, fan: null }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    const block = await screen.findByRole("button", { name: "Bloquear de 10:30 a 11:30" });
    await within(corner).findByRole("button", { name: "¿Qué tengo hoy?" });
    // La sugerencia vive en el hilo y «Cómo te fue hoy» en el panel: el rincón no los repite.
    expect(within(corner).queryByRole("button", { name: /Bloque de foco/ })).toBeNull();
    expect(within(corner).queryByRole("button", { name: "Cómo te fue hoy" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Cómo te fue hoy" })).toHaveLength(1);
    act(() => {
      fireEvent.click(block);
      fireEvent.click(block);
    });
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST" && c.path === "/v1/events")).toHaveLength(1),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.method === "POST" && c.path === "/v1/events")).toHaveLength(1);
    corner.remove();
  });

  it("a la noche, «Cómo te fue hoy» es la carta de adelante de la pila y el enlace del panel se marca para no repetirlo", async () => {
    seed();
    vi.setSystemTime(new Date(2026, 11, 13, 21, 0));
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000001",
        title: "Clase de Sistemas",
        start_at: at(16, 0, 14),
        duration_min: 90,
        mode: "estudio",
        status: "confirmed",
        location: "Aula Magna",
      },
    ];
    const stack = document.createElement("div");
    document.body.append(stack);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner: null, stack, fan: null }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    await within(stack).findByText("Cómo te fue hoy", { selector: ".y-scard-title" });
    expect(stack.querySelector(".y-scard.is-front")).toHaveTextContent("Cómo te fue hoy");
    // Desde 1320 px el panel lo esconde (today.css); sin pila sigue siendo el enlace.
    const link = screen.getByText("Cómo te fue hoy", { selector: ".y-hoy-recap" });
    expect(link).toHaveClass("is-in-stack");
    // En la franja de atrás, «Lo próximo» dice solo el cuándo, así entra el título.
    const tab = stack.querySelector(".y-scard:not(.is-front) .y-scard-tab") as HTMLElement;
    expect(tab).toHaveTextContent("Clase de Sistemas");
    expect(tab.querySelector("span")).toHaveTextContent(/^Mañana 16 hs$/);
    stack.remove();
  });

  it("de día, el resumen no está en la pila: el enlace del panel queda a la vista", async () => {
    seed();
    renderHoy();
    const link = await screen.findByText("Cómo te fue hoy", { selector: ".y-hoy-recap" });
    expect(link).not.toHaveClass("is-in-stack");
  });

  it("en la pila, «Lo próximo» lleva el tinte del modo del evento", async () => {
    seed();
    const stack = document.createElement("div");
    document.body.append(stack);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner: null, stack, fan: null }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    await within(stack).findByText("Clase de Sistemas", { selector: ".y-scard-title" });
    const front = stack.querySelector(".y-scard.is-front") as HTMLElement;
    expect(front).toHaveTextContent("Clase de Sistemas");
    expect(front.style.getPropertyValue("--tint")).toBe("var(--tint-estudio)");
    stack.remove();
  });

  it("en la columna derecha, el abanico siempre está: «Para después» o los recordatorios que vienen", async () => {
    const fan = document.createElement("div");
    document.body.append(fan);
    const claims: string[] = [];
    const renderWithFan = () =>
      render(
        <FrameSlotsContext.Provider
          value={{
            targets: { corner: null, stack: null, fan },
            claim: (name, kind) => {
              if (name === "fan") claims.push(kind);
              return () => {};
            },
          }}
        >
          <Providers>
            <HoyScreen />
          </Providers>
        </FrameSlotsContext.Provider>,
      );
    const loaded = () =>
      waitFor(() =>
        expect(
          ["/v1/tasks", "/v1/reminders"].every((p) =>
            calls.some((c) => c.method === "GET" && c.path.startsWith(p)),
          ),
        ).toBe(true),
      );
    // Vacío: ideas para hacer con Ynara (la columna nunca queda en blanco).
    const first = renderWithFan();
    await loaded();
    const idea = await within(fan).findByRole("button", { name: /Armar la lista de hoy/ });
    expect(within(fan).getByRole("region", { name: "Ideas para hoy" })).toBeInTheDocument();
    expect(within(fan).getAllByRole("button")).toHaveLength(3);
    expect(claims.at(-1)).toBe("content");
    await userEvent.click(idea);
    expect(startChat).toHaveBeenCalledWith("productividad", "Ayudame a armar la lista de hoy.");
    first.unmount();
    // Un recordatorio de mañana va al abanico; el de hoy queda solo en el hilo.
    db.reminders = [
      {
        id: "0193f040-0000-7000-8000-000000000001",
        text: "Llamar a Sofi",
        remind_at: at(18),
        status: "pending",
      },
      {
        id: "0193f040-0000-7000-8000-000000000002",
        text: "Pagar la luz",
        remind_at: at(9, 0, 14),
        status: "pending",
      },
      {
        id: "0193f040-0000-7000-8000-000000000003",
        text: "Ya hecho",
        remind_at: at(10, 0, 15),
        status: "done",
      },
    ];
    calls.length = 0;
    const second = renderWithFan();
    await loaded();
    await within(fan).findByRole("button", { name: /Pagar la luz/ });
    expect(within(fan).getByRole("region", { name: "Recordatorios" })).toBeInTheDocument();
    expect(within(fan).queryByText("Llamar a Sofi")).not.toBeInTheDocument();
    expect(within(fan).queryByText("Ya hecho")).not.toBeInTheDocument();
    second.unmount();
    // Con un pendiente para después: «Para después», con la carta.
    seed();
    renderWithFan();
    await within(fan).findByRole("button", { name: /Comprar el regalo/ });
    expect(within(fan).getByRole("region", { name: "Para después" })).toBeInTheDocument();
    expect(claims.at(-1)).toBe("content");
    fan.remove();
  });

  it("las ideas del abanico no repiten el consejo que ya está en el «Ahora»", async () => {
    const fan = document.createElement("div");
    document.body.append(fan);
    db.suggestions = [
      {
        id: "0193e001-0000-4000-8000-000000000001",
        title: "Armá la lista de hoy",
        why: "Lo elegiste para agendar, recordar y ejecutar.",
        mode: "productividad",
      },
    ];
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner: null, stack: null, fan }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    await screen.findByText("Armá la lista de hoy", { selector: ".y-hoy-now-title" });
    await within(fan).findByRole("button", { name: /Planear la semana/ });
    expect(within(fan).queryByText("Armar la lista de hoy")).not.toBeInTheDocument();
    expect(within(fan).queryByText("Armá la lista de hoy")).not.toBeInTheDocument();
    fan.remove();
  });

  it("«Lo próximo» mira más allá de dos semanas: un evento a los 15 días también cuenta", async () => {
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000009",
        title: "Daily con el equipo",
        start_at: at(12, 0, 28),
        duration_min: 30,
        mode: null,
        status: "confirmed",
        location: null,
      },
    ];
    renderHoy();
    const next = await screen.findByRole("button", { name: /Lo próximo/ });
    expect(next).toHaveTextContent("Daily con el equipo");
    expect(next).toHaveTextContent("El 28 de diciembre 12 hs");
  });

  it("pendientes: lo importante primero, el tinte del modo y «Para después» aparte", async () => {
    seed();
    renderHoy();
    const rows = await screen.findAllByRole("checkbox", {
      checked: false,
      name: /Entregar|Revisar/,
    });
    expect(rows[0]).toHaveTextContent("Entregar el informe");
    expect(rows[0]).toHaveTextContent("Lo importante");
    expect(rows[1]).toHaveTextContent("16:00");
    const later = screen.getByRole("region", { name: "Para después" });
    expect(within(later).getByText("Comprar el regalo")).toBeInTheDocument();
  });

  it("sumar un pendiente lo manda al backend", async () => {
    const user = userEvent.setup();
    renderHoy();
    await user.type(
      screen.getByRole("textbox", { name: "Sumar un pendiente" }),
      "llamar al banco{Enter}",
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/v1/tasks",
        body: { title: "Llamar al banco" },
      }),
    );
    expect(await screen.findByText("Llamar al banco")).toBeInTheDocument();
  });

  const add = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.click(screen.getByRole("textbox", { name: "Sumar un pendiente" }));
    await user.paste(text);
    await user.keyboard("{Enter}");
  };
  const posted = () => calls.find((c) => c.method === "POST" && c.path === "/v1/tasks")?.body;

  it("un día dicho al sumar un pendiente pasa a ser su fecha y se avisa adónde fue", async () => {
    const user = userEvent.setup();
    renderHoy();
    await add(user, "pagar la luz mañana a las 10");
    await waitFor(() =>
      expect(posted()).toEqual({
        title: "Pagar la luz",
        scheduled_at: expect.stringMatching(/^2026-12-14T10:00:00/),
      }),
    );
    expect(await screen.findAllByText("Lo sumé para mañana.")).not.toHaveLength(0);
  });

  describe("dos altas a la vez, y la primera falla", () => {
    const addTwo = async (error: Error) => {
      let fail = () => {};
      const slow = new Promise<void>((_, reject) => {
        fail = () => reject(error);
      });
      db.onAddTask = (title) => (title === "Uno" ? slow : Promise.resolve());
      const user = userEvent.setup();
      renderHoy();
      await add(user, "uno");
      await add(user, "dos");
      expect(await screen.findByText("Dos")).toBeInTheDocument();
      return { user, fail, field: screen.getByRole("textbox", { name: "Sumar un pendiente" }) };
    };

    it("con el campo vacío vuelve el texto y lo dice", async () => {
      const { fail, field } = await addTwo(new ApiError(500, null));
      fail();
      expect(await screen.findAllByText(/^No pude sumarlo/)).not.toHaveLength(0);
      expect(field).toHaveValue("uno");
    });

    it("con algo escrito no lo pisa: ofrece reintentar", async () => {
      const { user, fail, field } = await addTwo(new ApiError(500, null));
      await user.type(field, "tres");
      fail();
      const again = await screen.findByRole("button", { name: "Reintentar" });
      expect(field).toHaveValue("tres");
      db.onAddTask = undefined;
      await user.click(again);
      expect(await screen.findByText("Uno")).toBeInTheDocument();
      expect(field).toHaveValue("tres");
    });

    it("si no contestó a tiempo no se sabe: lo dice y no ofrece reintentar", async () => {
      const { user, fail, field } = await addTwo(new NoAnswerError());
      await user.type(field, "tres");
      fail();
      expect(await screen.findAllByText(/^No sé si se sumó «.+»\./)).not.toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
    });
  });

  it("sin un día dicho no se inventa una fecha ni se toca el texto", async () => {
    const user = userEvent.setup();
    renderHoy();
    await add(user, "llamar a las 5");
    await waitFor(() => expect(posted()).toEqual({ title: "Llamar a las 5" }));
  });

  it("«recordame…» en el campo de pendientes abre un recordatorio, no un pendiente", async () => {
    const user = userEvent.setup();
    renderHoy();
    await add(user, "recordame pagar la luz mañana a las 10");
    const sheet = await screen.findByRole("dialog", { name: "Nuevo recordatorio" });
    expect(within(sheet).getByLabelText("Qué")).toHaveValue("Pagar la luz");
    expect(posted()).toBeUndefined();
  });

  it("tildar un pendiente se puede deshacer", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("checkbox", { name: /Revisar briefs/ }));
    const patches = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);
    await waitFor(() => expect(patches()).toEqual([{ status: "done" }]));
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(patches()).toEqual([{ status: "done" }, { status: "pending" }]));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /Revisar briefs/ })).not.toBeChecked(),
    );
  });

  it("si el tilde no se guarda, vuelve y lo dice", async () => {
    seed();
    db.tasksDown = true;
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("checkbox", { name: /Revisar briefs/ }));
    expect(await screen.findAllByText(/^No pude marcarlo como hecho/)).not.toHaveLength(0);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /Revisar briefs/ })).not.toBeChecked(),
    );
  });

  it("si el pendiente ya no está, sale de la lista sin avisar una falla", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    const check = await screen.findByRole("checkbox", { name: /Revisar briefs/ });
    db.tasks = db.tasks.slice(1);
    await user.click(check);
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: /Revisar briefs/ })).toBeNull(),
    );
    expect(screen.queryByText(/^No pude/)).toBeNull();
    await waitFor(() => expect(screen.queryByText("Listo, pendiente hecho.")).toBeNull());
  });

  it("lo que se cerró hoy antes de entrar está en «Hechos hoy» y se puede reabrir", async () => {
    seed();
    const [task] = db.tasks;
    if (!task) throw new Error("seed");
    db.tasks = [{ ...task, status: "done", completed_at: at(9) }, ...db.tasks.slice(1)];
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByText("Hechos hoy · 1"));
    await user.click(screen.getByRole("checkbox", { name: /Revisar briefs/ }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: `/v1/tasks/${task.id}`,
        body: { status: "pending" },
      }),
    );
    expect(screen.queryByText("Hechos hoy · 1")).not.toBeInTheDocument();
  });

  it("con las flechas sobre el tirador se cambia el orden, el foco lo sigue y se guarda entero", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    const names = () => screen.getAllByRole("checkbox").map((c) => c.textContent);
    const grip = await screen.findByRole("button", { name: /^Mover «Entregar el informe»/ });
    expect(names()[0]).toMatch(/^Entregar/);
    act(() => grip.focus());
    await user.keyboard("{ArrowDown}");
    expect(names()[0]).toMatch(/^Revisar/);
    expect(screen.getByRole("button", { name: /^Mover «Entregar el informe»/ })).toHaveFocus();
    expect(screen.getByText("«Entregar el informe», lugar 2 de 2.")).toBeInTheDocument();
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/v1/tasks/reorder",
        // También los de otros días: el servidor los numera a todos.
        body: { ids: [taskId(1), taskId(2), taskId(3)] },
      }),
    );
    // Con la lista ya guardada, el orden queda.
    await waitFor(() => expect(names()[0]).toMatch(/^Revisar/));
  });

  it("si el orden no se guarda, vuelve al de antes y lo dice", async () => {
    seed();
    db.reorderDown = true;
    const user = userEvent.setup();
    renderHoy();
    const grip = await screen.findByRole("button", { name: /^Mover «Entregar el informe»/ });
    act(() => grip.focus());
    await user.keyboard("{ArrowDown}");
    expect(await screen.findAllByText(/^No pude guardar el orden/)).not.toHaveLength(0);
    await waitFor(() =>
      expect(screen.getAllByRole("checkbox")[0]?.textContent).toMatch(/^Entregar/),
    );
  });

  it("un arrastre que se cancela no deja la lista fija: después manda el orden guardado", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    const names = () => screen.getAllByRole("checkbox").map((c) => c.textContent);
    const grip = await screen.findByRole("button", { name: /^Mover «Entregar el informe»/ });
    const pointer = { pointerId: 1, isPrimary: true, button: 0 };
    fireEvent.pointerDown(grip, { ...pointer, clientY: 0 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 40 });
    await waitFor(() => expect(names()[0]).toMatch(/^Revisar/));
    fireEvent.pointerCancel(window, { ...pointer, clientY: 40 });
    await waitFor(() => expect(names()[0]).toMatch(/^Entregar/));
    // Otro orden, guardado desde otro lado, llega con la lista nueva.
    db.tasks = db.tasks.map((t, i) => ({ ...t, position: i }));
    await user.type(screen.getByRole("textbox", { name: /pendiente/i }), "Llamar{Enter}");
    await waitFor(() => expect(names()[0]).toMatch(/^Revisar/));
  });

  it("si no se pudo deshacer el bloque, lo dice y la sugerencia no vuelve", async () => {
    seed();
    db.deleteDown = true;
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: "Bloquear de 10:30 a 11:30" }));
    await user.click(await screen.findByRole("button", { name: "Deshacer" }));
    expect(await screen.findAllByText("No pude deshacerlo.")).not.toHaveLength(0);
    expect(screen.queryByText(/Mañana entregás el informe/)).not.toBeInTheDocument();
  });

  it("«Recordame algo» va a un modo que puede anotarlo", async () => {
    seed();
    chatMode.value = "vida";
    const corner = document.createElement("div");
    document.body.append(corner);
    const user = userEvent.setup();
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner, stack: null, fan: null }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    await user.click(await within(corner).findByRole("button", { name: "Recordame algo" }));
    expect(startChat).toHaveBeenCalledWith("productividad", "Recordame ");
    corner.remove();
  });

  it("«Cómo te fue hoy» sin nada para resumir ofrece contarlo", async () => {
    db.recap = { pending: true, date: NOW.toISOString(), headline: "", highlights: [] };
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: "Cómo te fue hoy" }));
    await user.click(await screen.findByRole("button", { name: "Contame cómo te fue" }));
    expect(startChat).toHaveBeenCalledWith("productividad");
  });

  it("«Contame de vos» está solo para quien todavía no contó nada", async () => {
    const userId = "0193a001-0000-4000-8000-000000000001";
    useUserStore.setState({ userId });
    const { unmount } = renderHoy();
    await screen.findByRole("textbox", { name: "Sumar un pendiente" });
    expect(screen.queryByText("Contame de vos")).not.toBeInTheDocument();
    unmount();
    useAboutLaterStore.getState().add(userId);
    renderHoy();
    expect(screen.getByRole("link", { name: /Contame de vos/ })).toHaveAttribute(
      "href",
      ABOUT_PATH,
    );
    useAboutLaterStore.getState().remove(userId);
    useUserStore.setState({ userId: null });
  });

  it("«Para después» deja ver el resto", async () => {
    db.tasks = Array.from({ length: 5 }, (_, i) => ({
      id: taskId(i + 1),
      title: `Tarea ${i + 1}`,
      status: "pending" as const,
      scheduled_at: at(9, 0, 15 + i),
      duration_min: null,
      mode: null,
      priority: "normal" as const,
    }));
    const user = userEvent.setup();
    renderHoy();
    const later = await screen.findByRole("region", { name: "Para después" });
    expect(within(later).queryByText("Tarea 4")).not.toBeInTheDocument();
    await user.click(within(later).getByRole("button", { name: "Y 2 más" }));
    const sheet = await screen.findByRole("dialog", { name: "Para después" });
    await user.click(within(sheet).getByRole("button", { name: /Tarea 5/ }));
    expect(await screen.findByRole("dialog", { name: "Pendiente" })).toBeInTheDocument();
  });

  it("si los recordatorios no llegan, lo dice y no afirma que no hay nada agendado", async () => {
    db.remindersDown = true;
    renderHoy();
    expect(await screen.findByText("No pude traer tus recordatorios.")).toBeInTheDocument();
    expect(await screen.findByText("Hoy no tenés eventos.")).toBeInTheDocument();
    expect(screen.queryByText("Hoy no tenés nada agendado.")).not.toBeInTheDocument();
  });

  it("tocar un recordatorio lo cierra, con deshacer", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    const rem = await screen.findByRole("button", {
      name: "Hecho: Llamar a Sofi, 18:00",
    });
    await user.click(rem);
    expect(rem).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: "/v1/reminders/0193f040-0000-7000-8000-000000000001",
        body: { status: "done" },
      }),
    );
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: "/v1/reminders/0193f040-0000-7000-8000-000000000001",
        body: { status: "pending" },
      }),
    );
  });

  it("el texto de un recordatorio abre su hoja: posponer solo ese día, con deshacer", async () => {
    seed();
    const series = db.reminders[0];
    if (!series) throw new Error("seed");
    series.recurrence = "RRULE:FREQ=DAILY";
    const at = new Date(series.remind_at);
    const later = new Date(at.getTime() + 60 * 60_000);
    const today = "0193f040-0000-7000-8000-0000000000aa";
    db.closeSeries = today;
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: /^Llamar a Sofi/ }));
    const sheet = await screen.findByRole("dialog", { name: "Llamar a Sofi" });
    expect(sheet).toHaveTextContent("Hoy, 18:00. Todos los días");
    // Mañana ya le toca: no se ofrece, sonaría dos veces.
    expect(within(sheet).queryByRole("button", { name: /Mañana/ })).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: /1 hora más tarde/ }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: `/v1/reminders/${series.id}/postpone`,
        body: { remind_at: isoLocal(later), occurrence_at: at.toISOString() },
      }),
    );
    expect(await screen.findAllByText("Lo pasé para las 19:00.")).not.toHaveLength(0);
    // Una sola fila, a la hora nueva, y el foco no se pierde con la que se movió.
    const ticks = () => screen.getAllByRole("button", { name: /Llamar a Sofi, / });
    await waitFor(() => expect(ticks()).toHaveLength(1));
    expect(ticks()[0]).toHaveAccessibleName("Hecho por hoy: Llamar a Sofi, 19:00");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Llamar a Sofi/ })).toHaveFocus(),
    );
    // El aviso nace en la hoja que se cierra y pasa a la página: antes, el clic se pierde.
    const undo = await waitFor(() => {
      const button = screen.getByRole("button", { name: "Deshacer" });
      expect(button.closest("dialog")).toBeNull();
      return button;
    });
    await user.click(undo);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: `/v1/reminders/${today}/postpone`,
        body: { remind_at: isoLocal(at), occurrence_at: later.toISOString() },
      }),
    );
    await waitFor(() =>
      expect(ticks().map((b) => b.getAttribute("aria-label"))).toEqual([
        "Hecho por hoy: Llamar a Sofi, 18:00",
      ]),
    );
  });

  it("borrar uno que se repite borra la serie, no el día", async () => {
    seed();
    const day = db.reminders[0];
    if (!day) throw new Error("seed");
    const next = new Date(day.remind_at);
    next.setDate(next.getDate() + 1);
    const series = "0193f040-0000-7000-8000-0000000000bb";
    day.series_id = series;
    db.reminders.push({
      ...day,
      id: series,
      remind_at: next.toISOString(),
      recurrence: "RRULE:FREQ=DAILY",
      series_id: null,
    });
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: /^Llamar a Sofi/ }));
    const sheet = await screen.findByRole("dialog", { name: "Llamar a Sofi" });
    await user.click(within(sheet).getByRole("button", { name: "Borrar la serie" }));
    expect(screen.queryByRole("button", { name: /^Hecho por hoy: Llamar/ })).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitFor(() =>
      expect(calls).toContainEqual({ method: "DELETE", path: `/v1/reminders/${series}` }),
    );
    // El foco sigue en la pantalla. Se espera acá: si no, salta en el medio de otro test.
    await waitFor(() => expect(document.body).not.toHaveFocus());
  });

  it("uno que se repite: cierra el de hoy y deshace con el id de esa fila", async () => {
    seed();
    const series = db.reminders[0];
    if (!series) throw new Error("seed");
    series.recurrence = "RRULE:FREQ=DAILY";
    const at = new Date(series.remind_at).toISOString();
    const today = "0193f040-0000-7000-8000-0000000000aa";
    db.closeSeries = today;
    const user = userEvent.setup();
    renderHoy();
    const row = await screen.findByRole("button", { name: /^Hecho por hoy: Llamar a Sofi, 18:00/ });
    await user.click(row);
    expect(await screen.findAllByText("Hecho por hoy.")).not.toHaveLength(0);
    expect(calls).toContainEqual({
      method: "PATCH",
      path: `/v1/reminders/${series.id}`,
      body: { status: "done", occurrence_at: at },
    });
    // Llega la lista nueva, con otro id: la fila es la misma y no pierde el foco.
    const lists = () => calls.filter((c) => c.method === "GET" && c.path.includes("reminders"));
    await waitFor(() => expect(lists().length).toBeGreaterThan(1));
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute("aria-pressed", "true");
    // Volver a tocarla la reabre.
    await user.click(row);
    await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "false"));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: `/v1/reminders/${today}`,
        body: { status: "pending" },
      }),
    );
    expect(screen.getByText("Todos los días")).toBeInTheDocument();
  });

  it("si la serie cambió de hora en otro lado, «Hecho» lo dice y muestra la nueva", async () => {
    seed();
    const series = db.reminders[0];
    if (!series) throw new Error("seed");
    series.recurrence = "RRULE:FREQ=DAILY";
    const user = userEvent.setup();
    renderHoy();
    const row = await screen.findByRole("button", { name: /^Hecho por hoy: Llamar a Sofi, 18:00/ });
    const later = new Date(new Date(series.remind_at).getTime() + 60 * 60_000).toISOString();
    db.reminders = db.reminders.map((r) => (r === series ? { ...r, remind_at: later } : r));
    await user.click(row);
    expect(await screen.findAllByText(/^No pude marcarlo como hecho/)).not.toHaveLength(0);
    expect(
      await screen.findByRole("button", { name: /^Hecho por hoy: Llamar a Sofi, 19:00/ }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("posponer uno que ya sonó deja el foco en su fila", async () => {
    seed();
    const rem = db.reminders[0];
    if (!rem) throw new Error("seed");
    rem.remind_at = new Date(Date.now() - 30 * 60_000).toISOString();
    rem.status = "sent";
    vi.setSystemTime(Date.now() + 437);
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: /^Llamar a Sofi/ }));
    await user.click(await screen.findByRole("button", { name: /En 1 hora/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Llamar a Sofi/ })).toHaveFocus(),
    );
  });

  it("deshacer mientras llega la lista nueva no vuelve a tachar la fila", async () => {
    seed();
    const series = db.reminders[0];
    if (!series) throw new Error("seed");
    series.recurrence = "RRULE:FREQ=DAILY";
    db.closeSeries = "0193f040-0000-7000-8000-0000000000aa";
    const user = userEvent.setup();
    renderHoy();
    const row = await screen.findByRole("button", { name: /^Hecho por hoy: Llamar a Sofi, 18:00/ });
    const lists = () => calls.filter((c) => c.method === "GET" && c.path.includes("reminders"));
    const before = lists().length;
    let release = () => {};
    db.remindersGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await user.click(row);
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
    const seen: (string | null)[] = [];
    const watch = new MutationObserver(() => seen.push(row.getAttribute("aria-pressed")));
    watch.observe(row, { attributes: true, attributeFilter: ["aria-pressed"] });
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    const reopened = () => calls.filter((c) => c.method === "PATCH").length;
    await waitFor(() => expect(reopened()).toBe(2));
    release();
    db.remindersGate = undefined;
    await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "false"));
    watch.disconnect();
    expect(new Set(seen)).toEqual(new Set(["false"]));
  });

  it("?pendiente=<id> abre la hoja del pendiente y pasarlo a mañana lo reprograma", async () => {
    seed();
    search.value = "pendiente=0193c001-0000-4000-8000-000000000001";
    const user = userEvent.setup();
    renderHoy();
    const sheet = await screen.findByRole("dialog", { name: "Pendiente" });
    expect(within(sheet).getByRole("textbox", { name: "Qué" })).toHaveValue("Revisar briefs");
    await user.click(within(sheet).getByRole("radio", { name: "Mañana" }));
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: "PATCH",
          path: "/v1/tasks/0193c001-0000-4000-8000-000000000001",
          body: { scheduled_at: expect.stringMatching(/^2026-12-14T16:00:00/) },
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Lo pasé para mañana."),
    );
    expect(replace).toHaveBeenCalledWith("/hoy");
  });

  it("guardar un pendiente que ya no está no avisa una falla ni que se guardó", async () => {
    seed();
    search.value = `pendiente=${taskId(1)}`;
    const user = userEvent.setup();
    renderHoy();
    const sheet = await screen.findByRole("dialog", { name: "Pendiente" });
    db.tasks = db.tasks.slice(1);
    await user.click(within(sheet).getByRole("radio", { name: "Mañana" }));
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: /Revisar briefs/ })).toBeNull(),
    );
    expect(screen.queryByText(/^No pude|^Lo pasé/)).toBeNull();
  });

  it("al borrar un evento el foco sigue en el hilo", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    const hilo = (await screen.findByRole("button", { name: /^Llamar a Sofi/ })).closest("ol");
    if (!hilo) throw new Error("sin hilo");
    await user.click(await within(hilo).findByRole("button", { name: /Clase de Sistemas/ }));
    const sheet = await screen.findByRole("dialog", { name: "Clase de Sistemas" });
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await waitFor(() => expect(hilo).toContainElement(document.activeElement as HTMLElement));
  });

  it("en la hoja del pendiente, un cuándo que no se entiende frena el guardado", async () => {
    seed();
    search.value = `pendiente=${taskId(1)}`;
    const user = userEvent.setup();
    renderHoy();
    const sheet = await screen.findByRole("dialog", { name: "Pendiente" });
    const when = within(sheet).getByLabelText("Cuándo");
    await user.type(when, "cuando pueda");
    await user.click(within(sheet).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(when).toHaveFocus());
    expect(when).toBeInvalid();
    expect(sheet).toHaveAttribute("open");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("cuenta nueva: los estados vacíos dicen qué hacer", async () => {
    renderHoy();
    expect(await screen.findByText("Nada pendiente para hoy.")).toBeInTheDocument();
    expect(await screen.findByText("Hoy no tenés nada agendado.")).toBeInTheDocument();
    // El vacío invita con un lugar donde hacerlo.
    expect(screen.getByRole("button", { name: "Agendar algo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Lo próximo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cómo te fue hoy" })).not.toBeInTheDocument();
  });

  it("con el día vacío, el rincón cambia lo que ya está contestado (y no cambia de alto)", async () => {
    const corner = document.createElement("div");
    document.body.append(corner);
    render(
      <FrameSlotsContext.Provider
        value={{ targets: { corner, stack: null, fan: null }, claim: () => () => {} }}
      >
        <Providers>
          <HoyScreen />
        </Providers>
      </FrameSlotsContext.Provider>,
    );
    await screen.findByRole("button", { name: "Agendar algo" });
    const chips = await within(corner).findAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual([
      "¿Qué tengo mañana?",
      "Hablar",
      "Cómo usar Ynara",
    ]);
    // La guía de uso, la misma de Vos.
    await userEvent.setup().click(within(corner).getByRole("button", { name: "Cómo usar Ynara" }));
    expect(await screen.findByRole("dialog", { name: "Cómo usar Ynara" })).toBeInTheDocument();
    corner.remove();
  });

  it("sin la agenda, el «Ahora» no afirma nada: lo dice y ofrece reintentar", async () => {
    seed();
    db.eventsDown = true;
    renderHoy();
    expect(await screen.findByText("No pude traer tu agenda.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
    expect(screen.queryByText(/Hoy no tenés nada agendado/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bloquear de/ })).not.toBeInTheDocument();
  });

  it("«Cómo te fue hoy» abre el resumen del día del backend", async () => {
    seed();
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: "Cómo te fue hoy" }));
    const sheet = await screen.findByRole("dialog", { name: "Cómo te fue hoy" });
    expect(within(sheet).getByText("Un día de foco.")).toBeInTheDocument();
    expect(within(sheet).getByText("Cerraste el mail")).toBeInTheDocument();
  });
});

describe("Hoy — reloj", () => {
  it("la cuenta regresiva no se congela: usa la hora real", async () => {
    seed();
    renderHoy();
    await screen.findByText("En 1 h 30 min");
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      vi.setSystemTime(new Date(2026, 11, 13, 11, 0));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await screen.findByText("En 30 min")).toBeInTheDocument();
  });
});
