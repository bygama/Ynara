import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { GoogleCalendarState, UserOut } from "@ynara/shared-schemas";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Call,
  emptyDb,
  type FakeDb,
  fakeApi,
  Providers,
} from "@/features/agenda/nuevo/testing";
import { useUserStore } from "@/stores/user";

// Domingo 13 de diciembre de 2026, 10:00. Solo se fija la fecha; los timers son reales.
const NOW = new Date(2026, 11, 13, 10, 0);
const DAY = 24 * 60 * 60 * 1000;

let db: FakeDb = emptyDb();
const calls: Call[] = [];
/** Lo que el banco de Hoy no trae: la cuenta, las charlas, el calendario y los avisos. */
const extra = vi.hoisted(() => ({
  me: null as UserOut | null,
  sessions: 0 as number | "down",
  calendar: null as GoogleCalendarState | null,
}));
vi.mock("@ynara/core/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ynara/core/api")>();
  return {
    ...real,
    api: {
      get: async (p: string) => {
        const path = p.split("?")[0];
        if (path === "/v1/auth/me") {
          if (!extra.me) throw new real.ApiError(404, null);
          return extra.me;
        }
        if (path === "/v1/sessions") {
          if (extra.sessions === "down") throw new real.ApiError(500, null);
          return { items: [], total: extra.sessions };
        }
        if (path === "/v1/integrations/google-calendar") {
          if (!extra.calendar) throw new real.ApiError(404, null);
          return extra.calendar;
        }
        if (path === "/v1/push/config") return { public_key: "AQIDBA" };
        return fakeApi(db, calls).get(p);
      },
      post: async (p: string, b: unknown) =>
        p.startsWith("/v1/push") ? {} : fakeApi(db, calls).post(p, b),
      patch: (p: string, b: unknown) => fakeApi(db, calls).patch(p, b),
      delete: (p: string) => fakeApi(db, calls).delete(p),
    },
  };
});

// Con mocks, el dispositivo de avisos simulado (el SW real no corre en jsdom), y un
// cliente de Google para que el paso del calendario exista.
vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...real,
    env: { ...real.env, NEXT_PUBLIC_GOOGLE_CLIENT_ID: "cliente-de-prueba" },
    shouldEnableMocks: true,
  };
});
const connect = vi.hoisted(() => vi.fn());
vi.mock("@/features/integrations/useGoogleCalendarConnect", () => ({
  useGoogleCalendarConnect: () => ({
    ready: true,
    busy: false,
    saving: false,
    phase: "idle",
    message: null,
    connect,
  }),
}));

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  usePathname: () => "/hoy",
  useSearchParams: () => new URLSearchParams(""),
}));
const startChat = vi.hoisted(() => vi.fn());
vi.mock("@/features/chat/useStartChat", () => ({ useStartChat: () => startChat }));
vi.mock("@/features/chat/autoMode", () => ({ useNewChatMode: () => "vida" }));

const { HoyScreen } = await import("./HoyScreen");
const { resetMockPushDevice } = await import("@/features/push/mockDevice");

const USER_ID = "0193f010-0000-7000-8000-0000000000aa";

function account(daysOld: number): UserOut {
  return {
    id: USER_ID,
    email: "nueva@ejemplo.com",
    display_name: "Juli",
    is_ephemeral: false,
    onboarding_completed: true,
    time_zone: "America/Argentina/Buenos_Aires",
    retention_sensitive_days: 365,
    preferences: { interested_modes: ["productividad"] },
    created_at: new Date(NOW.getTime() - daysOld * DAY).toISOString(),
    updated_at: NOW.toISOString(),
    has_password: true,
    has_google: false,
  };
}

const calendar = (connected: boolean): GoogleCalendarState => ({
  available: true,
  connected,
  status: connected ? "connected" : null,
  last_synced_at: null,
  imported_count: 0,
});

const advice = {
  id: "0193c002-0000-4000-8000-000000000002",
  title: "Armá la lista de hoy",
  why: "Lo elegiste para agendar, recordar y ejecutar.",
  mode: "productividad" as const,
};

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
  extra.me = account(1);
  extra.sessions = 0;
  extra.calendar = calendar(false);
  localStorage.clear();
  resetMockPushDevice();
  startChat.mockReset();
  push.mockReset();
  connect.mockReset();
  useUserStore.setState({ displayName: "Juli", token: "mock-token" });
  return () => vi.useRealTimers();
});

const renderHoy = () =>
  render(
    <Providers>
      <HoyScreen />
    </Providers>,
  );

const memo = () => JSON.parse(localStorage.getItem(`ynara.hoy.pasos:${USER_ID}`) ?? "{}");

describe("Hoy — primeros pasos de una cuenta nueva", () => {
  it("sin nada todavía, el «Ahora» propone charlar, con su porqué y una acción", async () => {
    const user = userEvent.setup();
    renderHoy();
    expect(await screen.findByText("Contame cómo es tu semana")).toBeInTheDocument();
    expect(screen.getByText(/Así empiezo a conocerte/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Empezar a charlar" }));
    // Abre la charla vacía: nada sale a nombre de la persona.
    expect(startChat).toHaveBeenCalledWith("vida");
  });

  it("«Ahora no» lo guarda, no pide otra cosa en el día y el siguiente sale mañana", async () => {
    const user = userEvent.setup();
    const first = renderHoy();
    await user.click(await screen.findByRole("button", { name: "Ahora no" }));
    const line = await screen.findByText("Hoy no tenés nada agendado.");
    await waitFor(() => expect(line).toHaveFocus());
    // Recién dicho que no, ni otro paso ni otra acción.
    expect(screen.queryByText("Agendá lo próximo que tengas")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Agendar algo" })).not.toBeInTheDocument();
    expect(memo()).toEqual({ charlar: "no" });

    // Volver a Hoy el mismo día no lo trae de nuevo.
    first.unmount();
    const again = renderHoy();
    expect(await screen.findByText("Hoy no tenés nada agendado.")).toBeInTheDocument();
    expect(screen.queryByText("Agendá lo próximo que tengas")).not.toBeInTheDocument();

    // Al otro día, el paso siguiente.
    again.unmount();
    vi.setSystemTime(new Date(NOW.getTime() + DAY));
    renderHoy();
    expect(await screen.findByText("Agendá lo próximo que tengas")).toBeInTheDocument();
    // Agendar es de Productividad, sea cual sea el modo del chat nuevo.
    await user.click(screen.getByRole("button", { name: "Agendar" }));
    expect(startChat).toHaveBeenCalledWith("productividad");
  });

  it("con algo en curso o por empezar, el paso cede y el «Ahora» dice lo del momento", async () => {
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000001",
        title: "Clase de Sistemas",
        start_at: new Date(2026, 11, 13, 9, 30).toISOString(),
        duration_min: 90,
        mode: "estudio",
        status: "confirmed",
        location: null,
      },
    ];
    renderHoy();
    expect(await screen.findByText("Hasta las 11.")).toBeInTheDocument();
    expect(screen.queryByText("Contame cómo es tu semana")).not.toBeInTheDocument();
  });

  it("sin nada de qué avisar, no pide el permiso de los avisos", async () => {
    extra.sessions = 1;
    extra.calendar = calendar(true);
    localStorage.setItem(`ynara.hoy.pasos:${USER_ID}`, JSON.stringify({ agendar: "no" }));
    renderHoy();
    expect(await screen.findByText("Hoy no tenés nada agendado.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prender avisos" })).not.toBeInTheDocument();
    // Queda anotado que los avisos no aplican: la próxima carga no reserva el alto de un
    // paso que no va a venir.
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(`ynara.hoy.pasos.na:${USER_ID}`) ?? "[]")).toEqual([
        "avisos",
      ]),
    );
  });

  it("lo hecho se da por hecho con el dato real y queda guardado", async () => {
    extra.sessions = 2;
    db.reminders = [
      {
        id: "0193f040-0000-7000-8000-000000000001",
        text: "Llamar a Sofi",
        remind_at: new Date(2026, 11, 13, 18).toISOString(),
        status: "pending",
      },
    ];
    const user = userEvent.setup();
    renderHoy();
    expect(await screen.findByText("Traé tu Google Calendar")).toBeInTheDocument();
    // Antes de conectar se dice para qué se usan los eventos, también en la charla.
    expect(screen.getByText(/tenerlos en cuenta cuando charlamos/)).toBeInTheDocument();
    expect(screen.getByText(/la app no está verificada/)).toBeInTheDocument();
    await waitFor(() => expect(memo()).toEqual({ charlar: "done", agendar: "done" }));
    await user.click(screen.getByRole("button", { name: "Conectar Google" }));
    expect(connect).toHaveBeenCalled();
  });

  it("con el calendario conectado, ofrece los avisos y prenderlos cierra los pasos", async () => {
    extra.sessions = 1;
    extra.calendar = calendar(true);
    db.reminders = [
      {
        id: "0193f040-0000-7000-8000-000000000001",
        text: "Llamar a Sofi",
        remind_at: new Date(2026, 11, 13, 18).toISOString(),
        status: "pending",
      },
    ];
    db.suggestions = [advice];
    const user = userEvent.setup();
    renderHoy();
    expect(await screen.findByText("¿Te aviso a la hora?")).toBeInTheDocument();
    expect(screen.getByText(/Te llegan como notificación/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Prender avisos" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Listo, avisos prendidos.");
    // Sin pasos pendientes vuelve lo de siempre. El recordatorio de las 18 tiene hora:
    // el «Ahora» lo dice y el consejo genérico no sale.
    expect(await screen.findByText("Tenés libre hasta las 18.")).toBeInTheDocument();
    expect(screen.queryByText("Armá la lista de hoy")).not.toBeInTheDocument();
  });

  it("si no se puede saber si ya charló, el paso se saltea en vez de esperar", async () => {
    extra.sessions = "down";
    renderHoy();
    expect(await screen.findByText("Agendá lo próximo que tengas")).toBeInTheDocument();
  });

  it("una cuenta de más de dos semanas no ve los pasos", async () => {
    extra.me = account(15);
    db.suggestions = [advice];
    renderHoy();
    expect(await screen.findByText("Armá la lista de hoy")).toBeInTheDocument();
    expect(screen.queryByText("Contame cómo es tu semana")).not.toBeInTheDocument();
  });

  it("descartados en este dispositivo, no vuelven", async () => {
    localStorage.setItem(
      `ynara.hoy.pasos:${USER_ID}`,
      JSON.stringify({ charlar: "no", agendar: "no", calendario: "no" }),
    );
    localStorage.setItem("ynara.push.nudge", "closed");
    renderHoy();
    expect(await screen.findByText("Hoy no tenés nada agendado.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agendar algo" })).toBeInTheDocument();
  });
});

describe("Hoy — consejos del día", () => {
  beforeEach(() => {
    extra.me = account(30);
  });

  it("el consejo abre el chat con el pedido en su modo, no bloquea un rato", async () => {
    db.suggestions = [advice];
    const user = userEvent.setup();
    renderHoy();
    expect(await screen.findByText(/Lo elegiste para agendar/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bloquear de/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Armar la lista" }));
    // Queda escrito, no se manda: lo que sale en la charla lo dice la persona.
    expect(startChat).toHaveBeenCalledWith("productividad", "Ayudame a armar la lista de hoy.");
  });

  it("el de Memoria lleva a la red", async () => {
    db.suggestions = [
      {
        id: "0193c002-0000-4000-8000-000000000005",
        title: "Mirá lo que Ynara va recordando",
        why: "Lo elegiste para no perder el hilo de tus charlas.",
        mode: "memoria",
      },
    ];
    const user = userEvent.setup();
    renderHoy();
    await user.click(await screen.findByRole("button", { name: "Ver tu memoria" }));
    expect(push).toHaveBeenCalledWith("/memoria");
    expect(startChat).not.toHaveBeenCalled();
  });

  it("con algo con hora por delante, el «Ahora» dice lo del día y no el consejo", async () => {
    db.suggestions = [advice];
    db.events = [
      {
        id: "0193d001-0000-4000-8000-000000000001",
        title: "Clase de Sistemas",
        start_at: new Date(2026, 11, 13, 11, 30).toISOString(),
        duration_min: 90,
        mode: "estudio",
        status: "confirmed",
        location: null,
      },
    ];
    // La propuesta de avisos ya contestada (con algo por delante, iría primero).
    localStorage.setItem("ynara.push.nudge", "closed");
    renderHoy();
    expect(await screen.findByText("Tenés libre hasta las 11:30.")).toBeInTheDocument();
    expect(screen.queryByText("Armá la lista de hoy")).not.toBeInTheDocument();
  });

  it("sin el dato de la cuenta (error), Hoy sigue como siempre", async () => {
    extra.me = null;
    db.suggestions = [advice];
    renderHoy();
    expect(await screen.findByText("Armá la lista de hoy")).toBeInTheDocument();
  });
});
