import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "client-id" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const del = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post, delete: del },
}));

const requestCode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/googleIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/googleIdentity")>()),
  loadGoogleOAuth2: async () => ({ initCodeClient: () => ({ requestCode }) }),
}));

const { VosCalendarRow, updatedCopy } = await import("./VosCalendarRow");

// jsdom no implementa showModal/close del <dialog>.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const NOT_CONNECTED = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};
const CONNECTED = {
  available: true,
  connected: true,
  status: "connected",
  last_synced_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  imported_count: 12,
};

beforeEach(() => {
  for (const fn of [get, post, del, requestCode]) fn.mockReset();
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id";
});

function renderRow() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <VosCalendarRow />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("VosCalendarRow", () => {
  it("no se muestra si el backend dice que no está disponible", async () => {
    get.mockResolvedValue({ ...NOT_CONNECTED, available: false });
    renderRow();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByText("Google Calendar")).not.toBeInTheDocument();
  });

  it("no se muestra ni pide nada sin Client ID", () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderRow();
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByText("Google Calendar")).not.toBeInTheDocument();
  });

  it("sin conexión ofrece «Conectar» y abre el popup en el clic", async () => {
    get.mockResolvedValue(NOT_CONNECTED);
    renderRow();
    const connect = await screen.findByRole("button", { name: "Conectar" });
    await waitFor(() => expect(connect).toBeEnabled());
    await userEvent.setup().click(connect);
    expect(requestCode).toHaveBeenCalledTimes(1);
  });

  it("conectada: estado, «Actualizada hace X», Actualizar y Desconectar", async () => {
    get.mockResolvedValue(CONNECTED);
    post.mockResolvedValue({ ...CONNECTED, imported_count: 13 });
    renderRow();
    expect(await screen.findByText(/Actualizada hace 5 min/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/v1/integrations/google-calendar/sync", undefined, {}),
    );
  });

  it("revocada: ofrece «Reconectar» y «Desconectar», no actualizar", async () => {
    get.mockResolvedValue({ ...CONNECTED, status: "revoked", connected: false });
    renderRow();
    expect(await screen.findByRole("button", { name: "Reconectar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desconectar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actualizar" })).not.toBeInTheDocument();
  });

  it("antes de conectar dice qué leo y que el cartel de Google es normal", async () => {
    get.mockResolvedValue(NOT_CONNECTED);
    renderRow();
    expect(await screen.findByText(/No escribo nada en Google/)).toBeInTheDocument();
    expect(screen.getByText(/no está verificada, elegí seguir/)).toBeInTheDocument();
  });

  it("conectado, ese aviso ya no está", async () => {
    get.mockResolvedValue(CONNECTED);
    renderRow();
    await screen.findByRole("button", { name: "Desconectar" });
    expect(screen.queryByText(/no está verificada/)).toBeNull();
  });

  it("desconectar pide confirmación y recién ahí llama al backend", async () => {
    get.mockResolvedValue(CONNECTED);
    del.mockResolvedValue(undefined);
    renderRow();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Desconectar" }));
    expect(del).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === "Desconectar",
    );
    expect(confirm).toBeDefined();
    if (confirm) await user.click(confirm);
    await waitFor(() => expect(del).toHaveBeenCalledWith("/v1/integrations/google-calendar", {}));
    expect(await screen.findByRole("button", { name: "Conectar" })).toBeInTheDocument();
  });
});

describe("updatedCopy", () => {
  it("dice hace cuánto, o que todavía trae", () => {
    const now = Date.parse("2026-12-14T12:00:00Z");
    expect(updatedCopy("2026-12-14T11:30:00Z", now)).toBe("Actualizada hace 30 min.");
    expect(updatedCopy("2026-12-14T11:59:50Z", now)).toBe("Actualizada recién.");
    expect(updatedCopy(null, now)).toMatch(/trayendo/);
  });
});
