import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El alta y el ingreso con el diseño nuevo: campos → acción principal de ancho completo →
 * «o» → Google → aviso de privacidad → cambio de pantalla, al pie. Con el diseño de
 * siempre el orden lo cubre `AuthStep.test.tsx`.
 */

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "test-client-id" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

// El botón real lo dibuja Google adentro de un iframe.
vi.mock("@/components/GoogleSignInButton", () => ({
  GoogleSignInButton: () => (
    <button type="button" data-testid="google-sign-in">
      Continuar con Google
    </button>
  ),
}));

const { AuthStep } = await import("./AuthStep");
const { PasswordRecovery } = await import("./PasswordRecovery");
const { forgetKnownAccount, markKnownAccount } = await import("@/lib/knownAccount");
const { noteSessionEnded } = await import("@/lib/sessionEnded");
const { useOnboardingStore } = await import("../store");

beforeEach(() => {
  forgetKnownAccount();
  noteSessionEnded(false);
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "test-client-id";
  useOnboardingStore.getState().reset();
});

function renderStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthStep />
    </QueryClientProvider>,
  );
}

/** `a` aparece antes que `b` en el documento. */
function expectBefore(a: Element, b: Element) {
  expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("AuthStep — diseño nuevo", () => {
  it("si la sesión se cerró sola, el ingreso lo explica; si no, no dice nada", async () => {
    markKnownAccount();
    noteSessionEnded(true);
    renderStep();
    expect(await screen.findByText(/Se cerró tu sesión.*probá con la nueva/)).toHaveAttribute(
      "role",
      "status",
    );
    cleanup();
    noteSessionEnded(false);
    renderStep();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.queryByText(/Se cerró tu sesión/)).toBeNull();
  });

  it("el alta: la acción va pegada a los campos y Google, el aviso y el cambio, debajo", () => {
    renderStep();

    const lastField = screen.getByLabelText("Repetir contraseña");
    const submit = screen.getByRole("button", { name: "Crear cuenta" });
    const or = screen.getByText("o", { exact: true });
    const google = screen.getByRole("button", { name: "Continuar con Google" });
    const privacy = screen.getByText(/^Tu memoria es tuya/);
    const switchLink = screen.getByRole("button", { name: "Iniciar sesión" });

    expectBefore(lastField, submit);
    expectBefore(submit, or);
    expectBefore(or, google);
    expectBefore(google, privacy);
    expectBefore(privacy, switchLink);
    // La acción va en el pie; la alternativa y lo demás, después del pie.
    const foot = submit.closest(".y-onb-foot");
    const after = google.closest(".y-onb-after");
    expect(foot).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after).toContainElement(privacy);
    expect(after).toContainElement(switchLink);
  });

  it("el alta: antes del primer campo, solo el titular y el título", () => {
    renderStep();

    const heading = screen.getByRole("heading", { level: 1, name: "Creá tu cuenta" });
    const header = heading.parentElement as HTMLElement;
    expect(header.querySelectorAll("p")).toHaveLength(0);
    expect(screen.queryByText(/^Soy Ynara/)).not.toBeInTheDocument();
  });

  it("el ingreso: la misma ubicación de la acción y de Google", () => {
    markKnownAccount();
    renderStep();

    const submit = screen.getByRole("button", { name: "Iniciar sesión" });
    const forgot = screen.getByRole("button", { name: "¿Te olvidaste la contraseña?" });
    const google = screen.getByRole("button", { name: "Continuar con Google" });
    const switchLink = screen.getByRole("button", { name: "Crear cuenta" });

    expectBefore(forgot, submit);
    expectBefore(submit, google);
    expectBefore(google, switchLink);
    expect(google.closest(".y-onb-after")).toContainElement(switchLink);
    // Quien vuelve no ve el aviso: ya tiene cuenta.
    expect(screen.queryByText(/^Tu memoria es tuya/)).not.toBeInTheDocument();
  });

  it("sin Client ID no hay «o» suelto", () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderStep();

    expect(screen.queryByText("o", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
  });

  it("los requisitos de la contraseña quedan a la vista y se marcan al escribir", async () => {
    renderStep();
    const field = screen.getByLabelText("Contraseña");
    expect(field).toHaveAccessibleDescription(/Al menos 10 caracteres, falta/);

    await userEvent.click(field);
    await userEvent.paste("abcdefghij");
    expect(field).toHaveAccessibleDescription(/Al menos 10 caracteres, listo/);
    expect(field).toHaveAccessibleDescription(/Un número, falta/);
    // Repetirla no los vuelve a pedir.
    expect(screen.getByLabelText("Repetir contraseña")).not.toHaveAccessibleDescription();
  });

  it("al recuperarla también: la contraseña nueva muestra lo que se le pide", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PasswordRecovery
          state={{ email: "vos@ejemplo.com", stage: "code", sentAt: null }}
          onChange={vi.fn()}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Contraseña nueva")).toHaveAccessibleDescription(
      /Al menos 10 caracteres, falta/,
    );
  });

  it("al entrar no se piden requisitos", () => {
    markKnownAccount();
    renderStep();
    expect(screen.getByLabelText("Contraseña")).not.toHaveAccessibleDescription();
  });
});
