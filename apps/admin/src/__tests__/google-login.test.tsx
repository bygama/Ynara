import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminStore } from "@/stores/admin";

/**
 * «Entrar con Google» en el login del panel: el botón existe solo con client id, el flujo
 * feliz guarda la sesión (token + `me`) y redirige, y un 401/403/409 de `/v1/auth/google`
 * muestra el error. Google Identity Services se reemplaza por un doble que entrega la
 * credencial; la red es MSW sobre el cliente real.
 */

const API = "http://localhost:8080";

const mocks = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_API_URL: "http://localhost:8080",
    NEXT_PUBLIC_ENABLE_MOCKS: false,
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: undefined as string | undefined,
  },
  replace: vi.fn(),
  deliver: { current: null as ((credential: string) => void) | null },
}));

vi.mock("@/lib/env", () => ({ env: mocks.env, shouldEnableMocks: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));
vi.mock("@/components/ui/YnaraWordmark", () => ({ YnaraWordmark: () => null }));
vi.mock("@/lib/googleIdentity", () => ({
  loadGoogleIdentity: () =>
    Promise.resolve({
      initialize: (config: { callback: (r: { credential: string }) => void }) => {
        mocks.deliver.current = (credential) => config.callback({ credential });
      },
      renderButton: (parent: HTMLElement) => {
        parent.appendChild(document.createElement("button")).textContent = "Google";
      },
    }),
}));

const { default: LoginPage } = await import("@/app/login/page");

const ME = {
  id: "u-1",
  email: "admin@ynara.app",
  display_name: "Admin",
  onboarding_completed: true,
  retention_sensitive_days: 30,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const server = setupServer(http.get(`${API}/v1/auth/me`, () => HttpResponse.json(ME)));

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

beforeEach(() => {
  mocks.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id.apps.googleusercontent.com";
  mocks.deliver.current = null;
  useAdminStore.getState().reset();
  sessionStorage.clear();
});

afterEach(() => {
  server.resetHandlers();
  mocks.replace.mockReset();
});

function renderLogin() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LoginPage />
    </QueryClientProvider>,
  );
}

async function clickGoogle(credential = "id-token") {
  await waitFor(() => expect(mocks.deliver.current).not.toBeNull());
  mocks.deliver.current?.(credential);
}

describe("login admin — Entrar con Google", () => {
  it("sin client id no hay botón y queda el login de siempre", () => {
    mocks.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderLogin();

    expect(screen.queryByTestId("google-sign-in")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeInTheDocument();
  });

  it("con client id muestra el botón debajo del form", async () => {
    renderLogin();

    expect(await screen.findByTestId("google-sign-in")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeInTheDocument();
  });

  it("flujo feliz: guarda la sesión y redirige a /", async () => {
    let body: unknown;
    server.use(
      http.post(`${API}/v1/auth/google`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          access_token: "tok-google",
          token_type: "bearer",
          refresh_token: "ref",
          account_linked: false,
        });
      }),
    );
    renderLogin();
    await clickGoogle("id-token-1");

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
    expect(body).toEqual({ credential: "id-token-1" });
    const state = useAdminStore.getState();
    expect(state.token).toBe("tok-google");
    expect(state.adminId).toBe("u-1");
    expect(state.displayName).toBe("Admin");
  });

  it.each([
    [401, { detail: "token invalido" }, "No pudimos validar tu cuenta de Google. Probá de nuevo."],
    [403, { detail: "forbidden" }, "Esta cuenta no tiene acceso al panel."],
    [
      409,
      { detail: { code: "google_link_requires_password", message: "x" } },
      "Ya hay una cuenta con este mail. Entrá con tu contraseña.",
    ],
  ])("un %i de /v1/auth/google muestra el error y no deja sesión", async (status, json, copy) => {
    server.use(http.post(`${API}/v1/auth/google`, () => HttpResponse.json(json, { status })));
    renderLogin();
    await clickGoogle();

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(useAdminStore.getState().token).toBeNull();
  });
});
