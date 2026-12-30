import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mock mutable de useUpdateMe (vi.hoisted) para poder variar mutateAsync por
// test (p. ej. rechazar el PATCH y verificar el revert de la retención).
const updateMe = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
  reset: vi.fn(),
}));
// Mock mutable de useMe (G3): por defecto sin data (la retención arranca en el
// default 365); los tests que ejercitan la hidratación setean `meQuery.data`.
const meQuery = vi.hoisted(() => ({
  data: undefined as
    | { retention_sensitive_days: number; has_password?: boolean; has_google?: boolean }
    | undefined,
}));
// Mock mutable del export de la cuenta: cada test define qué devuelve o con qué
// error falla `mutateAsync`, y si está en vuelo.
const accountExport = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
}));
vi.mock("@/features/profile/api", () => ({
  useUpdateMe: () => updateMe,
  useMe: () => meQuery,
  useAccountExport: () => accountExport,
  useDeleteAccount: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useDeleteChallenge: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
}));

// jsdom no implementa `URL.createObjectURL`: mockeamos solo la descarga y dejamos
// real el copy de errores (es lo que se verifica).
const downloadJson = vi.hoisted(() => vi.fn());
vi.mock("@/features/profile/download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/profile/download")>()),
  downloadJson,
}));

vi.mock("@/features/memory/api", () => ({
  useMemoryExport: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useMemoryWipePreview: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ semantic: 3, episodic: 2, procedural: 2, total: 7 }),
    isPending: false,
    reset: vi.fn(),
  }),
  useMemoryWipeExecute: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    reset: vi.fn(),
    error: null,
  }),
}));

vi.mock("@/hooks/useActiveMode", () => ({
  useActiveMode: () => "productividad",
}));

vi.mock("@/stores/user", () => ({
  useUserStore: (selector: (s: unknown) => unknown) =>
    selector({
      displayName: "Mateo",
      interestedModes: ["productividad"],
      token: "t1",
      setDisplayName: vi.fn(),
      reset: vi.fn(),
    }),
}));

vi.mock("@/stores/a11y", () => ({
  useA11yStore: (selector: (s: unknown) => unknown) =>
    selector({
      textSize: "md",
      highContrast: false,
      motion: "auto",
      setTextSize: vi.fn(),
      setHighContrast: vi.fn(),
      setMotion: vi.fn(),
    }),
  applyA11yClasses: vi.fn(),
}));

vi.mock("@/stores/theme", () => ({
  useThemeStore: (selector: (s: unknown) => unknown) =>
    selector({
      theme: "dark",
      setTheme: vi.fn(),
      toggleTheme: vi.fn(),
      reset: vi.fn(),
    }),
  applyThemeClass: vi.fn(),
}));

// LivingField usa canvas + ResizeObserver: los mockeamos para jsdom.
vi.mock("@/components/ui/LivingField", () => ({
  LivingField: () => <div data-testid="living-field" />,
}));

// HeroReveal usa GSAP: mockeamos a un wrapper simple.
vi.mock("@/components/ui/HeroReveal", () => ({
  HeroReveal: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// Flags mutables: por defecto como en el producto (plan pago apagado).
const flags = vi.hoisted(() => ({ avisos: false, checkin: false, paidPlan: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

// Cargamos el componente después de los mocks.
import { ApiError } from "@ynara/core/api";
// biome-ignore lint/style/useImportType: se usa en JSX
import React from "react";
import { useShowReasoningStore } from "@/stores/showReasoning";
import { TuView } from "./TuView";

// jsdom no implementa showModal/close: stubs mínimos para Sheet.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

// TuView usa `useQueryClient` (logout total limpia la cache): envolvemos en un
// QueryClientProvider real. Las mutations de red siguen mockeadas arriba.
function renderTuView() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <TuView />
    </QueryClientProvider>,
  );
}

describe("TuView — smoke", () => {
  beforeEach(() => {
    // Reset entre tests: por defecto el PATCH resuelve (los tests que quieren
    // fallo lo sobrescriben) y `me` sin data (retención en el default 365).
    updateMe.mutateAsync = vi.fn().mockResolvedValue({ display_name: "Mateo" });
    meQuery.data = undefined;
    flags.paidPlan = false;
  });

  it("renderiza el nombre del usuario como heading principal", () => {
    renderTuView();
    expect(screen.getByRole("heading", { level: 1, name: "Mateo" })).toBeInTheDocument();
  });

  it("muestra el avatar con la inicial del nombre", () => {
    renderTuView();
    expect(screen.getByRole("img", { name: /avatar de mateo/i })).toBeInTheDocument();
  });

  it("no ofrece ni nombra el plan pago mientras no exista", () => {
    renderTuView();
    expect(screen.queryByText(/plan gratis/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /premium/i })).not.toBeInTheDocument();
  });

  it("con el plan pago prendido muestra el plan y el acceso a Premium", () => {
    flags.paidPlan = true;
    renderTuView();
    expect(screen.getByText(/plan gratis/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /subir a premium/i })).toBeInTheDocument();
  });

  it("muestra el campo de nombre con el valor del usuario", () => {
    renderTuView();
    const input = screen.getByRole("textbox", { name: /cómo te llama ynara/i });
    expect((input as HTMLInputElement).value).toBe("Mateo");
  });

  it("muestra los links de memoria", () => {
    renderTuView();
    expect(screen.getByRole("link", { name: /tu memoria/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /buscar/i })).toBeInTheDocument();
  });

  it("muestra el botón destructivo de borrar memoria", () => {
    renderTuView();
    expect(screen.getByRole("button", { name: /borrar toda mi memoria/i })).toBeInTheDocument();
  });

  it("muestra la fila de borrar la cuenta y abre su dialog", () => {
    // Una cuenta con contraseña: el dialog la pide.
    meQuery.data = { retention_sensitive_days: 365, has_password: true, has_google: false };
    renderTuView();
    // El dialog está cerrado: su botón de confirmar no está montado.
    expect(screen.queryByRole("button", { name: "Borrar mi cuenta" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /borrar mi cuenta/i }));

    expect(screen.getByRole("button", { name: "Borrar mi cuenta" })).toBeDisabled();
    expect(screen.getByLabelText("Tu contraseña")).toBeInTheDocument();
  });

  it("muestra el botón de cerrar sesión", () => {
    renderTuView();
    expect(screen.getByRole("button", { name: /cerrar sesión/i })).toBeInTheDocument();
  });

  it("muestra el selector de tema Claro/Oscuro", () => {
    renderTuView();
    // ChipGroup de tema renderiza opciones como radio/button
    expect(screen.getByText(/claro/i)).toBeInTheDocument();
    expect(screen.getByText(/oscuro/i)).toBeInTheDocument();
  });

  it("«Ver razonamiento» vive en Apariencia y prende el del chat", () => {
    useShowReasoningStore.getState().reset();
    renderTuView();
    const toggle = screen.getByRole("switch", { name: "Ver razonamiento" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(useShowReasoningStore.getState().enabled).toBe(true);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    useShowReasoningStore.getState().reset();
  });

  it("muestra el footer con el año y el tagline", () => {
    renderTuView();
    expect(screen.getByText(/ynara · 2026/i)).toBeInTheDocument();
    expect(screen.getByText(/pensar mejor, recordar siempre/i)).toBeInTheDocument();
  });

  it("muestra el botón de exportar memoria", () => {
    renderTuView();
    expect(screen.getByRole("button", { name: /exportar mi memoria/i })).toBeInTheDocument();
  });

  it("hidrata la retención con el valor real del backend (me)", async () => {
    // G3: `me` trae la retención persistida → el chip arranca en ese valor, no en
    // el default 365.
    meQuery.data = { retention_sensitive_days: 90 };
    renderTuView();
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: /90 días/i })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    expect(screen.getByRole("radio", { name: /1 año/i })).toHaveAttribute("aria-checked", "false");
  });

  it("revierte la retención al valor previo si el PATCH falla", async () => {
    updateMe.mutateAsync = vi.fn().mockRejectedValue(new Error("boom"));
    renderTuView();
    // Default: "1 año" (365) seleccionado.
    expect(screen.getByRole("radio", { name: /1 año/i })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("radio", { name: /30 días/i }));

    // El server rechaza → vuelve a 365, no queda en 30 (no miente sobre la retención).
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: /1 año/i })).toHaveAttribute("aria-checked", "true"),
    );
    expect(screen.getByRole("radio", { name: /30 días/i })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("TuView — descargar todos mis datos", () => {
  // JSON crudo del backend (sintético). Es lo que tiene que ir al archivo.
  const raw = { version: 1, extra_del_backend: "se conserva" };

  beforeEach(() => {
    accountExport.mutateAsync = vi.fn().mockResolvedValue({ parsed: {}, raw });
    accountExport.isPending = false;
  });

  function clickDownload() {
    fireEvent.click(screen.getByRole("button", { name: /descargar todos mis datos/i }));
  }

  it("descarga el JSON crudo con el nombre del backend y avisa", async () => {
    renderTuView();
    clickDownload();

    expect(await screen.findByText("Tus datos se descargaron.")).toBeInTheDocument();
    expect(accountExport.mutateAsync).toHaveBeenCalledTimes(1);
    expect(downloadJson).toHaveBeenCalledWith(raw, "ynara-account-export.json");
  });

  it("muestra un error genérico si falla", async () => {
    accountExport.mutateAsync = vi.fn().mockRejectedValue(new ApiError(500, null));
    renderTuView();
    clickDownload();

    expect(
      await screen.findByText(
        "No pude descargar tus datos. Fijate si tenés conexión y probá de nuevo.",
      ),
    ).toBeInTheDocument();
    expect(downloadJson).not.toHaveBeenCalled();
  });

  it("ante un 429 con Retry-After dice cuándo reintentar", async () => {
    accountExport.mutateAsync = vi
      .fn()
      .mockRejectedValue(
        new ApiError(429, { detail: "x" }, undefined, new Headers({ "Retry-After": "3600" })),
      );
    renderTuView();
    clickDownload();

    expect(
      await screen.findByText(
        "Hubo varias descargas hace poco. Probá de nuevo en una hora, como mucho.",
      ),
    ).toBeInTheDocument();
    expect(downloadJson).not.toHaveBeenCalled();
  });

  it("ante un 429 sin Retry-After legible no inventa un plazo", async () => {
    // El header puede faltar o no ser legible (por ejemplo, un proxy que no lo reenvía).
    accountExport.mutateAsync = vi.fn().mockRejectedValue(new ApiError(429, { detail: "x" }));
    renderTuView();
    clickDownload();

    expect(
      await screen.findByText("Hubo varias descargas hace poco. Probá de nuevo en un rato."),
    ).toBeInTheDocument();
  });

  it("dos clicks antes del re-render piden una sola vez", async () => {
    let resolve: (value: unknown) => void = () => {};
    accountExport.mutateAsync = vi.fn().mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    renderTuView();
    clickDownload();
    clickDownload();

    expect(accountExport.mutateAsync).toHaveBeenCalledTimes(1);
    resolve({ parsed: {}, raw });
    expect(await screen.findByText("Tus datos se descargaron.")).toBeInTheDocument();
  });

  it("después de una descarga se puede volver a pedir", async () => {
    renderTuView();
    clickDownload();
    expect(await screen.findByText("Tus datos se descargaron.")).toBeInTheDocument();

    clickDownload();
    await waitFor(() => expect(accountExport.mutateAsync).toHaveBeenCalledTimes(2));
  });

  it("después de un error se puede volver a pedir", async () => {
    accountExport.mutateAsync = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, null))
      .mockResolvedValueOnce({ parsed: {}, raw });
    renderTuView();
    clickDownload();
    expect(
      await screen.findByText(
        "No pude descargar tus datos. Fijate si tenés conexión y probá de nuevo.",
      ),
    ).toBeInTheDocument();

    clickDownload();
    expect(await screen.findByText("Tus datos se descargaron.")).toBeInTheDocument();
    expect(accountExport.mutateAsync).toHaveBeenCalledTimes(2);
  });

  it("mientras está en vuelo muestra el pendiente y no vuelve a pedir", () => {
    accountExport.isPending = true;
    renderTuView();

    expect(screen.getByText("Descargando…")).toBeInTheDocument();
    clickDownload();
    expect(accountExport.mutateAsync).not.toHaveBeenCalled();
  });
});
