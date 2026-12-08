import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterAll, describe, expect, it, vi } from "vitest";

// La cuenta de desarrollo se lee al importar el módulo: el env va antes del import.
vi.stubEnv("NEXT_PUBLIC_DEV_LOGIN_EMAIL", "dev@example.com");
vi.stubEnv("NEXT_PUBLIC_DEV_LOGIN_PASSWORD", "clave-local-1");

const logIn = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/auth")>()),
  logIn,
}));

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
}));

const { AuthStep } = await import("./AuthStep");

afterAll(() => {
  vi.unstubAllEnvs();
});

const NOW = "2026-12-08T12:00:00Z";
function session(onboardingCompleted: boolean) {
  return {
    userId: "00000000-0000-4000-8000-000000000002",
    token: "acc-dev",
    refreshToken: "ref-dev",
    user: {
      id: "00000000-0000-4000-8000-000000000002",
      email: "dev@example.com",
      display_name: "Mateo",
      is_ephemeral: false,
      onboarding_completed: onboardingCompleted,
      time_zone: "UTC",
      retention_sensitive_days: 180,
      preferences: {},
      created_at: NOW,
      updated_at: NOW,
      has_password: true,
      has_google: false,
    },
  };
}

function renderStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthStep />
    </QueryClientProvider>,
  );
}

describe("AuthStep — entrada automática de desarrollo", () => {
  it("entra sola con la cuenta de desarrollo y va a la app", async () => {
    logIn.mockResolvedValue(session(true));
    renderStep();

    expect(screen.getByRole("heading", { name: "Entrando…" })).toBeInTheDocument();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
    expect(logIn).toHaveBeenCalledWith({ email: "dev@example.com", password: "clave-local-1" });
  });

  it("si la entrada falla, muestra el login de siempre", async () => {
    logIn.mockRejectedValue(new Error("network"));
    renderStep();

    expect(await screen.findByLabelText("Contraseña")).toBeInTheDocument();
  });
});
