import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DailyTimeSchema } from "@ynara/shared-schemas";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useInstallStore } from "@/features/install/installStore";
import { ACCOUNT_PREF_DEFAULTS, type AccountPrefs } from "@/features/profile/useAccountPreferences";

// Con mocks, `usePush` usa el dispositivo simulado (el SW real no corre en jsdom).
const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: true,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: true }));

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const del = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post, delete: del },
}));

const { VosPushGroup, pushHasSwitch, pushStatusText } = await import("./VosPushGroup");
const { MOCK_SEED_KEY, resetMockPushDevice } = await import("@/features/push/mockDevice");

const KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

function seed(value: Record<string, unknown>) {
  localStorage.setItem(MOCK_SEED_KEY, JSON.stringify(value));
  resetMockPushDevice();
}

function renderGroup(value: Partial<AccountPrefs> = {}) {
  const set = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <VosPushGroup prefs={{ value: { ...ACCOUNT_PREF_DEFAULTS, ...value }, set }} ready />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { set };
}

/** El aviso (el kit lo repite en una región `sr-only` para el lector de pantalla). */
const toast = async (text: string) => (await screen.findAllByText(text))[0];

const general = () => screen.getByRole("switch", { name: "Avisos en este dispositivo" });

beforeEach(() => {
  localStorage.clear();
  useInstallStore.setState({ promptEvent: null, ios: false, installed: false });
  resetMockPushDevice();
  get.mockReset().mockResolvedValue({ public_key: KEY });
  post.mockReset().mockResolvedValue("");
  del.mockReset().mockResolvedValue("");
});

// jsdom no implementa showModal/close del <dialog> (la hoja de iPhone).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe("pushStatusText y pushHasSwitch", () => {
  it("cada estado tiene una sola bajada, y el interruptor solo donde se puede usar", () => {
    expect(pushStatusText("ios-install")).toBe(
      "Para recibir avisos, agregá Ynara a la pantalla de inicio.",
    );
    expect(pushStatusText("unavailable")).toBe("Los avisos no están disponibles todavía.");
    expect(pushStatusText("denied")).toBe(
      "Están bloqueados en este navegador. Se permiten desde los ajustes del sitio.",
    );
    expect(pushStatusText("off")).toBe("Para que te lleguen aunque Ynara esté cerrada.");
    expect(pushStatusText("on")).toBe("Te llegan aunque Ynara esté cerrada.");
    expect(pushHasSwitch("on")).toBe(true);
    expect(pushHasSwitch("loading")).toBe(true);
    for (const state of ["unsupported", "ios-install", "unavailable", "denied", "error"] as const) {
      expect(pushHasSwitch(state)).toBe(false);
    }
  });
});

describe("VosPushGroup", () => {
  it("sin soporte lo dice y no ofrece nada que tocar", async () => {
    seed({ support: "unsupported" });
    renderGroup();
    expect(await screen.findByText("Este navegador no puede mostrar avisos.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("en iPhone sin instalar, «Cómo» abre los pasos", async () => {
    seed({ support: "ios-install" });
    renderGroup();
    expect(
      await screen.findByText("Para recibir avisos, agregá Ynara a la pantalla de inicio."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cómo" }));
    expect(screen.getByRole("dialog", { name: "Instalar Ynara" })).toBeInTheDocument();
  });

  it("sin claves en el servidor, no están disponibles todavía", async () => {
    get.mockResolvedValue({ public_key: null });
    renderGroup();
    expect(await screen.findByText("Los avisos no están disponibles todavía.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("con el permiso bloqueado, dice dónde permitirlo", async () => {
    seed({ permission: "denied" });
    renderGroup();
    expect(await screen.findByText(/Se permiten desde los ajustes del sitio/)).toBeInTheDocument();
  });

  it("si no puede leer la config, ofrece reintentar", async () => {
    get.mockRejectedValueOnce(new Error("red")).mockResolvedValue({ public_key: KEY });
    renderGroup();
    await userEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
    expect(await screen.findByRole("switch", { name: "Avisos en este dispositivo" })).toBeEnabled();
  });

  it("apagado no muestra los tipos; al prender, suscribe, aparecen y se puede probar", async () => {
    post.mockImplementation(async (path: string) => (path === "/v1/push/test" ? { sent: 1 } : ""));
    renderGroup();
    await waitFor(() => expect(general()).not.toHaveAttribute("aria-disabled"));
    expect(general()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Para que te lleguen aunque Ynara esté cerrada.")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Recordatorios" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mandar uno de prueba" })).toBeNull();

    await userEvent.click(general());
    await waitFor(() => expect(general()).toHaveAttribute("aria-checked", "true"));
    expect(post).toHaveBeenCalledWith(
      "/v1/push/subscriptions",
      expect.objectContaining({ endpoint: expect.stringMatching(/^https:/) }),
    );
    expect(await screen.findByRole("switch", { name: "Eventos" })).toBeEnabled();
    expect(screen.getByText("Te llegan aunque Ynara esté cerrada.")).toBeInTheDocument();

    await userEvent.click(await screen.findByRole("button", { name: "Mandar uno de prueba" }));
    expect(post).toHaveBeenCalledWith("/v1/push/test");
    expect(await toast("Te mandé un aviso de prueba.")).toBeInTheDocument();
  });

  it("mientras pide, el interruptor conserva el foco y un segundo toque no hace nada", async () => {
    let release: () => void = () => {};
    post.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("");
        }),
    );
    renderGroup();
    await waitFor(() => expect(general()).not.toHaveAttribute("aria-disabled"));
    const sw = general();
    sw.focus();
    await userEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-disabled", "true"));
    expect(sw).toHaveFocus();
    await userEvent.click(sw);
    expect(screen.queryByText(/No pude/)).toBeNull();
    release();
    await waitFor(() => expect(sw).not.toHaveAttribute("aria-disabled"));
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("un tipo se cambia en la cuenta", async () => {
    seed({ permission: "granted", subscribed: true });
    const { set } = renderGroup();
    await userEvent.click(await screen.findByRole("switch", { name: "Resumen de la mañana" }));
    expect(set).toHaveBeenCalledWith("notify_daily", false);
  });

  it("elegís cuánto antes avisa de un evento", async () => {
    seed({ permission: "granted", subscribed: true });
    const { set } = renderGroup({ notify_events_lead_min: 30 });
    const lead = await screen.findByRole("combobox", { name: "Cuánto antes te aviso" });
    expect(lead).toHaveTextContent("30 minutos antes");
    await userEvent.click(lead);
    expect(screen.getAllByRole("option").map((o) => o.textContent?.trim())).toEqual([
      "5 minutos antes",
      "10 minutos antes",
      "15 minutos antes",
      "30 minutos antes",
      "1 hora antes",
    ]);
    await userEvent.click(screen.getByRole("option", { name: "1 hora antes" }));
    expect(set).toHaveBeenCalledWith("notify_events_lead_min", 60);
  });

  it("elegís a qué hora llega el resumen, de 5:00 a 11:55", async () => {
    seed({ permission: "granted", subscribed: true });
    const { set } = renderGroup();
    const time = await screen.findByRole("combobox", { name: "A qué hora te llega" });
    expect(time).toHaveTextContent("8:30");
    await userEvent.click(time);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(84);
    expect(options[0]).toHaveTextContent("5:00");
    expect(options[83]).toHaveTextContent("11:55");
    await userEvent.click(screen.getByRole("option", { name: "7:05" }));
    expect(set).toHaveBeenCalledWith("notify_daily_time", "07:05");
    expect(DailyTimeSchema.safeParse("07:05").success).toBe(true);
  });

  // Guardado: 8:30. El backend manda hasta 90 minutos después de la hora elegida.
  it.each([
    { at: 7, pick: "8:00", says: null },
    { at: 9, pick: "7:00", says: "Desde mañana te llega a las 7:00." },
    { at: 9, pick: "8:00", says: "Si el de hoy ya te llegó, el próximo es mañana a las 8:00." },
    { at: 9, pick: "10:00", says: "Si el de hoy ya te llegó, el próximo es mañana a las 10:00." },
  ])("a las $at, elegir las $pick dice desde cuándo rige", async ({ at, pick, says }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 5, at, 0) });
    try {
      seed({ permission: "granted", subscribed: true });
      renderGroup();
      await userEvent.click(await screen.findByRole("combobox", { name: "A qué hora te llega" }));
      await userEvent.click(screen.getByRole("option", { name: pick }));
      if (says) expect(await toast(says)).toBeInTheDocument();
      else expect(screen.queryByText(/mañana (te|a las)/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("con un tipo apagado, su ajuste no se muestra", async () => {
    seed({ permission: "granted", subscribed: true });
    renderGroup({ notify_events: false });
    expect(await screen.findByRole("combobox", { name: "A qué hora te llega" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Cuánto antes te aviso" })).toBeNull();
  });

  it("ofrece instalar Ynara si el navegador deja", async () => {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event("beforeinstallprompt"), {
      prompt,
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    });
    useInstallStore.setState({ promptEvent: event });
    renderGroup();
    await userEvent.click(screen.getByRole("button", { name: "Instalar" }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("si la persona lo bloquea, el foco pasa a la fila, que lo explica", async () => {
    seed({ answer: "denied" });
    renderGroup();
    await waitFor(() => expect(general()).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(general());
    const row = await screen.findByRole("group", { name: "Avisos en este dispositivo" });
    await waitFor(() => expect(row).toHaveFocus());
    expect(row).toHaveAccessibleDescription(
      "Están bloqueados en este navegador. Se permiten desde los ajustes del sitio.",
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("si cierra el pedido sin contestar, queda apagado y lo dice", async () => {
    seed({ answer: "default" });
    renderGroup();
    await waitFor(() => expect(general()).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(general());
    expect(await toast("No se prendieron. Probá de nuevo cuando quieras.")).toBeInTheDocument();
    expect(general()).toHaveAttribute("aria-checked", "false");
  });

  it("si el servidor no guarda la suscripción, queda apagado y avisa", async () => {
    post.mockRejectedValue(new Error("500"));
    renderGroup();
    await waitFor(() => expect(general()).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(general());
    expect(await toast("No pude prender los avisos. Probá de nuevo.")).toBeInTheDocument();
    expect(general()).toHaveAttribute("aria-checked", "false");
  });

  it("al apagar, desuscribe, lo borra del servidor y los tipos se van", async () => {
    seed({ permission: "granted", subscribed: true });
    renderGroup();
    await waitFor(() => expect(general()).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(general());
    await waitFor(() => expect(general()).toHaveAttribute("aria-checked", "false"));
    expect(del).toHaveBeenCalledWith("/v1/push/subscriptions", {
      body: { endpoint: expect.stringMatching(/^https:/) },
    });
    expect(screen.queryByRole("switch", { name: "Recordatorios" })).toBeNull();
  });

  it("la prueba sin dispositivos suscriptos lo dice", async () => {
    seed({ permission: "granted", subscribed: true });
    post.mockResolvedValue({ sent: 0 });
    renderGroup();
    await userEvent.click(await screen.findByRole("button", { name: "Mandar uno de prueba" }));
    expect(await toast("No hay ningún dispositivo suscripto.")).toBeInTheDocument();
  });
});
