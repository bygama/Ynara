import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useA11yStore } from "@/stores/a11y";
import { useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";

// ── Mocks: navegación, perfil, preferencias y exports ───────────────────────
vi.mock("@/lib/features", async (original) => {
  const { FEATURES } = await original<typeof import("@/lib/features")>();
  return { FEATURES: { ...FEATURES, newDesign: true } };
});
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
}));

const ME_DATA = {
  email: "ana@ynara.test",
  retention_sensitive_days: 90,
  has_password: true,
  has_google: false,
  preferences: {} as Record<string, unknown>,
};
const PLAN = {
  plan: "free",
  premium_until: null,
  billing_enabled: false,
  price_ars: 8500,
  subscription: null,
  usage: { chat_percent: 37, voice_percent: 13, voice_minutes_used: 4, voice_minutes_limit: 30 },
  premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
};
const me = vi.hoisted(() => ({
  data: undefined as Record<string, unknown> | undefined,
  isError: false,
  refetch: vi.fn(),
}));
const session = vi.hoisted(() => ({ clearWebSession: vi.fn() }));
vi.mock("@/lib/session", () => session);
const prefs = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
const updateMe = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }));
vi.mock("@/features/profile/api", () => ({
  useMe: () => me,
  useUpdateMe: () => updateMe,
  useUpdatePreferences: () => prefs,
  useAccountExport: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteAccount: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useDeleteChallenge: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
  // La contraseña y las sesiones se prueban en `VosAccountGroup.test.tsx`.
  useChangePassword: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useSetPassword: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  usePasswordChallenge: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
  useRevokeOtherSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/features/memory/api", () => ({
  useMemoryExport: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMemoryWipePreview: () => ({
    mutateAsync: vi.fn(() => new Promise(() => {})),
    reset: vi.fn(),
  }),
  useMemoryWipeExecute: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
}));

// El plan: `VosPlanGroup.test.tsx` prueba el grupo; acá, que esté.
vi.mock("@ynara/core/features/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/billing")>()),
  useBillingMe: () => ({ data: PLAN, isError: false, refetch: vi.fn() }),
}));

import { PRIVACY_CONTROLLER } from "@/features/legal/controller";
import { clampVoiceSpeed } from "@/features/profile/useAccountPreferences";
import { VosView } from "./VosView";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <VosView />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Contraste, movimiento, velocidad y razonamiento van plegados. */
const openMore = () => fireEvent.click(screen.getByRole("button", { name: /^Contraste/ }));

const SERVER_PREFS = {
  hands_free: false,
  speak_replies: true,
  voice_speed: 1,
  memory_paused: false,
};

beforeEach(() => {
  me.data = { ...ME_DATA, preferences: { ...SERVER_PREFS } };
  me.isError = false;
  // Como `useUpdatePreferences`: al confirmar, `me` ya trae lo nuevo.
  prefs.mutateAsync.mockImplementation(async (patch: Record<string, unknown>) => {
    Object.assign(me.data?.preferences as Record<string, unknown>, patch);
    return {};
  });
  updateMe.mutateAsync.mockResolvedValue({ display_name: "Mateo" });
  useUserStore.setState({ token: "t", displayName: "Mateo" });
  useThemeStore.setState({ theme: "light" });
  useA11yStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("VosView — diseño nuevo", () => {
  it("la cabecera de marca con tu nombre", () => {
    renderView();
    expect(screen.getByRole("heading", { level: 1, name: "Mateo" })).toBeInTheDocument();
  });

  it("el plan y el uso de hoy se ven siempre, sin ofrecer pagar", () => {
    renderView();
    const plan = screen.getByRole("region", { name: "Plan" });
    expect(within(plan).getByText("Gratuito")).toBeInTheDocument();
    expect(within(plan).getByRole("meter", { name: "Chat" })).toBeInTheDocument();
    expect(within(plan).queryByRole("button")).toBeNull();
  });

  it("los interruptores de la cuenta guardan solo lo que cambió", async () => {
    renderView();
    const handsFree = screen.getByRole("switch", { name: "Manos libres" });
    expect(handsFree).toHaveAttribute("aria-checked", "false");
    await userEvent.click(handsFree);
    expect(handsFree).toHaveAttribute("aria-checked", "true");
    expect(prefs.mutateAsync).toHaveBeenCalledWith({ hands_free: true });

    // Lo que trajo la cuenta se respeta.
    expect(screen.getByRole("switch", { name: "Leer las respuestas" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await userEvent.click(screen.getByRole("switch", { name: "Pausar la memoria" }));
    expect(prefs.mutateAsync).toHaveBeenCalledWith({ memory_paused: true });
  });

  it("si la cuenta no lo guarda, el interruptor vuelve y avisa", async () => {
    prefs.mutateAsync.mockRejectedValueOnce(new Error("boom"));
    renderView();
    const handsFree = screen.getByRole("switch", { name: "Manos libres" });
    await userEvent.click(handsFree);
    await waitFor(() => expect(handsFree).toHaveAttribute("aria-checked", "false"));
    expect((await screen.findAllByText(/No pude guardarlo en tu cuenta/)).length).toBeGreaterThan(
      0,
    );
  });

  it("el tema se aplica en el acto y viaja con la cuenta; si falla, vuelve", async () => {
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: "Noche" }));
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(prefs.mutateAsync).toHaveBeenCalledWith({ theme: "dark" });

    prefs.mutateAsync.mockRejectedValueOnce(new Error("boom"));
    await userEvent.click(screen.getByRole("radio", { name: "Sistema" }));
    await waitFor(() => expect(useThemeStore.getState().theme).toBe("dark"));
  });

  it("si falla un cambio viejo, no pisa uno más nuevo", async () => {
    let fail: (e: Error) => void = () => {};
    prefs.mutateAsync.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: "Noche" }));
    await userEvent.click(screen.getByRole("radio", { name: "Sistema" }));
    await act(async () => fail(new Error("boom")));
    expect(useThemeStore.getState().theme).toBe("system");
  });

  it("la accesibilidad manda solo el campo que cambió", async () => {
    renderView();
    openMore();
    await userEvent.click(screen.getByRole("radio", { name: "Grande" }));
    expect(useA11yStore.getState().textSize).toBe("lg");
    expect(prefs.mutateAsync).toHaveBeenLastCalledWith({ a11y: { text_size: "lg" } });
    await userEvent.click(screen.getByRole("radio", { name: "Menos" }));
    expect(prefs.mutateAsync).toHaveBeenLastCalledWith({ a11y: { motion: "reduce" } });
    await userEvent.click(screen.getByRole("switch", { name: "Alto contraste" }));
    expect(prefs.mutateAsync).toHaveBeenLastCalledWith({ a11y: { high_contrast: true } });
    expect(useA11yStore.getState().textSize).toBe("lg");
  });

  it("mientras no llega la cuenta, lo que vive en ella no se toca", () => {
    me.data = undefined;
    renderView();
    openMore();
    for (const name of ["Manos libres", "Leer las respuestas", "Pausar la memoria"]) {
      expect(screen.getByRole("switch", { name })).toBeDisabled();
    }
    expect(screen.getByRole("slider", { name: "Velocidad de la voz" })).toBeDisabled();
    const retention = screen.getByRole("radiogroup", { name: "Cuánto tiempo guardar lo sensible" });
    for (const radio of within(retention).getAllByRole("radio")) expect(radio).toBeDisabled();
    // El tema y la accesibilidad son de este dispositivo: siguen andando.
    expect(screen.getByRole("radio", { name: "Noche" })).toBeEnabled();
  });

  it("si la cuenta no llega, lo dice y deja reintentar", async () => {
    me.data = undefined;
    me.isError = true;
    renderView();
    expect(
      screen.getByText("No pude traer tus ajustes de la cuenta").closest("[role=alert]"),
    ).not.toBeNull();
    expect(screen.getByRole("switch", { name: "Pausar la memoria" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(me.refetch).toHaveBeenCalled();
  });

  it("la velocidad de la voz se guarda cuando el deslizador queda quieto", () => {
    vi.useFakeTimers();
    renderView();
    openMore();
    const slider = screen.getByRole("slider", { name: "Velocidad de la voz" });
    fireEvent.change(slider, { target: { value: "1.15" } });
    fireEvent.change(slider, { target: { value: "1.2" } });
    expect(prefs.mutateAsync).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(prefs.mutateAsync).toHaveBeenCalledTimes(1);
    expect(prefs.mutateAsync).toHaveBeenCalledWith({ voice_speed: 1.2 });
  });

  it("si te vas con el deslizador recién movido, la velocidad se guarda igual", () => {
    vi.useFakeTimers();
    const { unmount } = renderView();
    openMore();
    fireEvent.change(screen.getByRole("slider", { name: "Velocidad de la voz" }), {
      target: { value: "0.9" },
    });
    expect(prefs.mutateAsync).not.toHaveBeenCalled();
    unmount();
    expect(prefs.mutateAsync).toHaveBeenCalledWith({ voice_speed: 0.9 });
  });

  it("la retención de lo sensible arranca en lo guardado y se cambia", async () => {
    renderView();
    const group = screen.getByRole("radiogroup", { name: "Cuánto tiempo guardar lo sensible" });
    expect(within(group).getByRole("radio", { name: "90 días" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await userEvent.click(within(group).getByRole("radio", { name: "30 días" }));
    expect(updateMe.mutateAsync).toHaveBeenCalledWith({ retention_sensitive_days: 30 });
  });

  it("las secciones van en orden y lo que borra, al final", () => {
    renderView();
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual([
      "Cuenta y seguridad",
      "Preferencias",
      "Avisos",
      "Datos y privacidad",
      "Plan",
      "Ayuda",
      "Borrar tu memoria o tu cuenta",
    ]);
  });

  it("lo de privacidad está a la vista, sin abrir nada", () => {
    renderView();
    const data = screen.getByRole("region", { name: "Datos y privacidad" });
    expect(within(data).getByRole("switch", { name: "Pausar la memoria" })).toBeVisible();
    for (const name of ["Exportar", "Descargar"]) {
      expect(within(data).getByRole("button", { name })).toBeVisible();
    }
    expect(within(data).queryByRole("button", { expanded: false })).toBeNull();
  });

  it("la ayuda responde preguntas y dice a quién escribirle", async () => {
    renderView();
    const help = screen.getByRole("region", { name: "Ayuda" });
    expect(within(help).getByRole("link", { name: PRIVACY_CONTROLLER.email })).toHaveAttribute(
      "href",
      `mailto:${PRIVACY_CONTROLLER.email}`,
    );
    await userEvent.click(
      within(help).getByRole("button", { name: "Ver las preguntas frecuentes" }),
    );
    const sheet = screen.getByRole("dialog", { name: "Preguntas frecuentes" });
    const question = within(sheet).getByRole("button", { name: /no me llegan los avisos/ });
    await userEvent.click(question);
    expect(question).toHaveAttribute("aria-expanded", "true");
    expect(within(sheet).getByText(/pantalla de inicio/)).toBeVisible();
  });

  it("en tus datos, la política de privacidad está a un toque", () => {
    renderView();
    expect(screen.getByRole("link", { name: "Leer" })).toHaveAttribute("href", "/privacidad");
  });

  it("borrar la memoria abre su confirmación (y no la de la cuenta)", async () => {
    renderView();
    expect(screen.queryByRole("dialog", { name: "Borrar tu memoria" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Borrar memoria" }));
    expect(screen.getByRole("dialog", { name: "Borrar tu memoria" })).toHaveAttribute("open");
    expect(screen.queryByRole("dialog", { name: "Borrar tu cuenta" })).toBeNull();
  });

  it("borrar la cuenta abre su confirmación (con la contraseña)", async () => {
    renderView();
    expect(screen.queryByRole("dialog", { name: "Borrar tu cuenta" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Borrar cuenta" }));
    const dialog = screen.getByRole("dialog", { name: "Borrar tu cuenta" });
    expect(dialog).toHaveAttribute("open");
    expect(within(dialog).getAllByLabelText(/contraseña/i).length).toBeGreaterThan(0);
  });

  it("cerrar sesión pide confirmación y limpia la sesión", async () => {
    renderView();
    await userEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(session.clearWebSession).not.toHaveBeenCalled();
    const modal = screen.getByRole("alertdialog", { name: "¿Cerrar sesión?" });
    await userEvent.click(within(modal).getByRole("button", { name: "Cerrar sesión" }));
    expect(session.clearWebSession).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith("/onboarding");
  });

  it("«Cómo usar Ynara» abre la guía en una hoja (celular), desde la primera pantalla", async () => {
    renderView();
    expect(screen.queryByRole("dialog", { name: "Cómo usar Ynara" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Ver cómo usar Ynara" }));
    const sheet = screen.getByRole("dialog", { name: "Cómo usar Ynara" });
    expect(sheet).toHaveAttribute("open");
    expect(
      within(sheet).getByRole("heading", { level: 3, name: "Hablame como quieras" }),
    ).toBeInTheDocument();
    // La hoja se cierra con su cruz: la guía no suma «Saltar».
    expect(within(sheet).queryByRole("button", { name: "Saltar" })).toBeNull();
    await userEvent.click(within(sheet).getByRole("button", { name: "Cerrar" }));
    await waitFor(() => expect(sheet).not.toHaveAttribute("open"));
  });

  it("el nombre no se guarda si no es válido", async () => {
    renderView();
    const input = screen.getByLabelText("Cómo te llamo");
    await userEvent.clear(input);
    await userEvent.type(input, "M");
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(updateMe.mutateAsync).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
  });
});

describe("clampVoiceSpeed", () => {
  it("redondea a centésimos y acota a 0,8–1,3", () => {
    expect(clampVoiceSpeed(1.3000000004)).toBe(1.3);
    expect(clampVoiceSpeed(2)).toBe(1.3);
    expect(clampVoiceSpeed(0.5)).toBe(0.8);
    expect(clampVoiceSpeed(1.1499999)).toBe(1.15);
  });
});
