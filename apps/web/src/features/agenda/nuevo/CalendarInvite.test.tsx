import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "client-id" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

const get = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post: vi.fn(), delete: vi.fn() },
}));

const requestCode = vi.hoisted(() => vi.fn());
const loadFails = vi.hoisted(() => ({ value: false }));
const loadHangs = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/googleIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/googleIdentity")>()),
  loadGoogleOAuth2: async () => {
    if (loadHangs.value) return new Promise<never>(() => {});
    if (loadFails.value) throw new Error("sin red");
    return { initCodeClient: () => ({ requestCode }) };
  },
}));

const { CalendarInvite, importedToast, useCalendarInvite } = await import("./CalendarInvite");

const STATE = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  get.mockReset();
  requestCode.mockReset();
  loadFails.value = false;
  loadHangs.value = false;
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id";
});

describe("useCalendarInvite", () => {
  it("se ofrece si el backend lo tiene y la cuenta no lo conectó", async () => {
    get.mockResolvedValue(STATE);
    const { result } = renderHook(() => useCalendarInvite(), { wrapper });
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("conectado o no disponible, no", async () => {
    get.mockResolvedValue({ ...STATE, connected: true, status: "connected" });
    const connected = renderHook(() => useCalendarInvite(), { wrapper });
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(connected.result.current).toBe(false);
    get.mockResolvedValue({ ...STATE, available: false });
    const off = renderHook(() => useCalendarInvite(), { wrapper });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(off.result.current).toBe(false);
  });

  it("sin cliente de Google ni siquiera pregunta", () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    const { result } = renderHook(() => useCalendarInvite(), { wrapper });
    expect(result.current).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });
});

describe("CalendarInvite", () => {
  it("el toque abre el popup de Google en el mismo gesto", async () => {
    render(<CalendarInvite suffix="." />, { wrapper });
    const link = screen.getByRole("button", { name: "traé tu Google Calendar" });
    // No arranca deshabilitado mientras carga el script de Google.
    expect(link).toBeEnabled();
    await new Promise((r) => setTimeout(r, 0));
    await userEvent.click(link);
    expect(requestCode).toHaveBeenCalledTimes(1);
  });

  it("si Google no cargó, lo dice recién cuando se toca", async () => {
    loadFails.value = true;
    render(<CalendarInvite />, { wrapper });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(/No pude abrir Google/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "traé tu Google Calendar" }));
    expect(screen.getByText("No pude abrir Google. Probá de nuevo en un rato.")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(requestCode).not.toHaveBeenCalled();
  });
});

describe("CalendarInvite mientras carga Google", () => {
  it("un toque antes de tiempo pide un segundo, no anuncia una falla", async () => {
    loadHangs.value = true;
    render(<CalendarInvite suffix="." />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "traé tu Google Calendar" }));
    expect(screen.getByText("Un segundo, estoy abriendo Google: tocá de nuevo.")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(requestCode).not.toHaveBeenCalled();
  });
});

describe("importedToast", () => {
  it("concuerda en número", () => {
    expect(importedToast(0)).toBe("Google Calendar conectado.");
    expect(importedToast(1)).toBe("Listo, entró 1 evento.");
    expect(importedToast(12)).toBe("Listo, entraron 12 eventos.");
  });
});
