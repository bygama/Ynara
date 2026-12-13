import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "client-id" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post },
}));

// El popup lo abre Google: el doble guarda la configuración de cada cliente y deja
// disparar su callback.
type Config = {
  login_hint?: string;
  callback: (r: { code?: string; error?: string }) => void;
  error_callback?: (e: { type: string }) => void;
};
const gis = vi.hoisted(() => ({
  configs: [] as Config[],
  requests: [] as number[],
}));
vi.mock("@/lib/googleIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/googleIdentity")>()),
  loadGoogleOAuth2: async () => ({
    initCodeClient: (config: Config) => {
      gis.configs.push(config);
      return { requestCode: () => gis.requests.push(gis.configs.indexOf(config)) };
    },
  }),
}));

const { CalendarStep, importedCopy } = await import("./CalendarStep");
const { useOnboardingStore } = await import("../store");

const STATE = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  nav.push.mockReset();
  nav.replace.mockReset();
  gis.configs.length = 0;
  gis.requests.length = 0;
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id";
  useOnboardingStore.getState().reset();
  useOnboardingStore.getState().setAuth({ userId: "u1", token: "tok-draft", mode: "signup" });
});

function renderStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CalendarStep />
    </QueryClientProvider>,
  );
}

describe("CalendarStep", () => {
  it("pide el estado con el token del draft (el user store todavía no tiene sesión)", async () => {
    get.mockResolvedValue(STATE);
    renderStep();
    await screen.findByRole("button", { name: "Conectar Google Calendar" });
    expect(get).toHaveBeenCalledWith("/v1/integrations/google-calendar", {
      headers: { Authorization: "Bearer tok-draft" },
    });
  });

  it("dice qué se lee, que no se escribe y que se desconecta desde Vos", async () => {
    get.mockResolvedValue(STATE);
    renderStep();
    await screen.findByRole("button", { name: "Conectar Google Calendar" });
    expect(screen.getByRole("heading", { name: "Traé tu calendario" })).toBeInTheDocument();
    expect(screen.getByText(/solo para mostrártelos/)).toBeInTheDocument();
    expect(screen.getByText(/No escribo nada en Google/)).toBeInTheDocument();
    expect(screen.getByText(/desde Vos/)).toBeInTheDocument();
  });

  it("«Ahora no» sigue al nombre sin conectar", async () => {
    get.mockResolvedValue(STATE);
    renderStep();
    await userEvent.setup().click(await screen.findByRole("button", { name: "Ahora no" }));
    expect(nav.push).toHaveBeenCalledWith("/onboarding/nombre");
    expect(useOnboardingStore.getState().currentStep).toBe("nombre");
    expect(post).not.toHaveBeenCalled();
  });

  it("conectar manda el código con el token del draft y cuenta los eventos", async () => {
    get.mockResolvedValue(STATE);
    post.mockResolvedValue({
      ...STATE,
      connected: true,
      status: "connected",
      last_synced_at: "2026-12-14T10:00:00-03:00",
      imported_count: 7,
    });
    renderStep();
    const user = userEvent.setup();
    const connect = await screen.findByRole("button", { name: "Conectar Google Calendar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    expect(gis.requests).toEqual([0]);
    gis.configs[0]?.callback({ code: "4/abc" });
    expect(await screen.findByText("Entraron 7 eventos de tu calendario.")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith(
      "/v1/integrations/google-calendar",
      { code: "4/abc" },
      { headers: { Authorization: "Bearer tok-draft" } },
    );
    await user.click(screen.getByRole("button", { name: "Seguir" }));
    expect(nav.push).toHaveBeenCalledWith("/onboarding/nombre");
  });

  it("sin refresh token no reabre el popup solo: avisa y deja tocar de nuevo", async () => {
    get.mockResolvedValue(STATE);
    post.mockRejectedValueOnce(
      new ApiError(400, { detail: { code: "no_refresh_token", message: "x" } }),
    );
    renderStep();
    const user = userEvent.setup();
    const connect = await screen.findByRole("button", { name: "Conectar Google Calendar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    gis.configs[0]?.callback({ code: "4/uno" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Tocá de nuevo para terminar de conectar.",
    );
    // Fuera del clic el navegador bloquearía el popup: no se pidió otro código.
    expect(gis.requests).toEqual([0]);
    expect(gis.configs).toHaveLength(1);
    expect(gis.configs[0]).not.toHaveProperty("prompt");
    const retry = screen.getByRole("button", { name: "Terminar de conectar" });
    await user.click(retry);
    expect(gis.requests).toEqual([0, 0]);
  });

  it("cerrar el popup o rechazar el permiso no muestra errores", async () => {
    get.mockResolvedValue(STATE);
    renderStep();
    const user = userEvent.setup();
    const connect = await screen.findByRole("button", { name: "Conectar Google Calendar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    gis.configs[0]?.error_callback?.({ type: "popup_closed" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    gis.configs[0]?.callback({ error: "access_denied" });
    await waitFor(() => expect(connect).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it("si falta el permiso del calendario explica qué hacer", async () => {
    get.mockResolvedValue(STATE);
    post.mockRejectedValue(
      new ApiError(422, { detail: { code: "calendar_scope_missing", message: "x" } }),
    );
    renderStep();
    const user = userEvent.setup();
    const connect = await screen.findByRole("button", { name: "Conectar Google Calendar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    gis.configs[0]?.callback({ code: "4/abc" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/permiso tildado/);
  });

  it("se salta solo si el backend dice que no está disponible", async () => {
    get.mockResolvedValue({ ...STATE, available: false });
    renderStep();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/onboarding/nombre"));
    expect(screen.queryByRole("button", { name: "Conectar Google Calendar" })).toBeNull();
  });

  it("se salta solo si el estado falla o no hay Client ID", async () => {
    get.mockRejectedValue(new ApiError(500, {}));
    renderStep();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/onboarding/nombre"));
  });

  it("sin sesión en el draft vuelve al primer paso", async () => {
    useOnboardingStore.getState().reset();
    renderStep();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/onboarding/auth"));
  });
});

describe("conectado con la primera sincronización fallida", () => {
  it("no dice que está trayendo los eventos: dice que no pudo y que se actualiza desde Vos", async () => {
    get.mockResolvedValue(STATE);
    post.mockResolvedValue({ ...STATE, connected: true, status: "error" });
    renderStep();
    const user = userEvent.setup();
    const connect = await screen.findByRole("button", { name: "Conectar Google Calendar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);
    gis.configs[0]?.callback({ code: "4/abc" });
    expect(await screen.findByText(/todavía no pude traer los eventos/)).toBeInTheDocument();
    expect(screen.getByText(/desde Vos/)).toBeInTheDocument();
    expect(screen.queryByText(/Estoy trayendo/)).not.toBeInTheDocument();
  });
});

describe("importedCopy", () => {
  const base = { ...STATE, connected: true, status: "connected" as const };
  it("no dice «0 eventos» mientras todavía los trae", () => {
    expect(importedCopy({ ...base, last_synced_at: null })).toMatch(/trayendo/);
    expect(importedCopy({ ...base, last_synced_at: "2026-12-14T10:00:00-03:00" })).toMatch(
      /No encontré eventos/,
    );
    expect(importedCopy({ ...base, imported_count: 1 })).toBe("Entró 1 evento de tu calendario.");
  });
});
