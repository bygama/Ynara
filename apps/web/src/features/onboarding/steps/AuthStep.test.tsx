import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import {
  GOOGLE_ACCOUNT_LINKED_COPY,
  GOOGLE_SIGN_IN_CONFLICT_COPY,
  GoogleSignInIncompleteError,
  INVITE_ERROR_COPY,
  SIGNUP_LOGIN_FAILED_COPY,
  SignupLoginError,
} from "@ynara/core/features/auth";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// signUp real pega a /register + /token; acá se aísla el form del signup.
const signUp = vi.hoisted(() => vi.fn());
const logIn = vi.hoisted(() => vi.fn());
const logInWithGoogle = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/auth")>()),
  signUp,
  logIn,
  logInWithGoogle,
}));

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
}));

// El Client ID se lee del env en build; acá se prende y se apaga por test.
const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

// El botón real lo dibuja Google: el doble entrega una credencial nueva por clic.
vi.mock("@/components/GoogleSignInButton", () => {
  let clicks = 0;
  return {
    GoogleSignInButton: ({ onCredential }: { onCredential: (credential: string) => void }) => (
      <button
        type="button"
        onClick={() => {
          clicks += 1;
          onCredential(`cred-${clicks}`);
        }}
      >
        Continuar con Google
      </button>
    ),
  };
});

const { AuthStep } = await import("./AuthStep");
const { PASSWORD_MISMATCH_COPY } = await import("../schemas");
const { useOnboardingStore } = await import("../store");
const { forgetKnownAccount, hasKnownAccount, markKnownAccount } = await import(
  "@/lib/knownAccount"
);

beforeEach(() => {
  signUp.mockReset();
  logIn.mockReset();
  logInWithGoogle.mockReset();
  forgetKnownAccount();
  replace.mockReset();
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
  useOnboardingStore.getState().reset();
});

function renderStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthStep />
    </QueryClientProvider>,
  );
}

/**
 * Estamos en el login: su botón de enviar es «Iniciar sesión». En el alta hay otro
 * botón con ese nombre (el enlace para cambiar de pantalla), por eso se pide que sea
 * el de enviar: sin eso, la prueba pasaría sin haber salido del alta.
 */
function expectLoginScreen() {
  expect(screen.getByRole("button", { name: "Iniciar sesión" })).toHaveAttribute("type", "submit");
}

async function fillAndSubmit(user = userEvent.setup()) {
  await user.type(screen.getByLabelText("Email"), "nueva@example.com");
  await user.type(screen.getByLabelText("Contraseña"), "supersecreta1");
  await user.type(screen.getByLabelText("Repetir contraseña"), "supersecreta1");
  await user.click(screen.getByRole("button", { name: "Crear cuenta" }));
}

describe("AuthStep — repetir la contraseña", () => {
  async function submitWithMismatch() {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email"), "nueva@example.com");
    await user.type(screen.getByLabelText("Contraseña"), "supersecreta1");
    await user.type(screen.getByLabelText("Repetir contraseña"), "supersecreta2");
    await user.click(screen.getByRole("button", { name: "Crear cuenta" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Repetir contraseña")).toHaveAccessibleDescription(
        PASSWORD_MISMATCH_COPY,
      ),
    );
    return user;
  }

  it("si no coinciden, avisa en la repetida y no crea la cuenta", async () => {
    renderStep();

    await submitWithMismatch();

    expect(signUp).not.toHaveBeenCalled();
    // El aviso es de la repetida: la primera contraseña cumple las reglas.
    expect(screen.getByLabelText("Contraseña")).not.toHaveAccessibleDescription();
  });

  it("al corregir la primera contraseña, el aviso de la repetida se va solo", async () => {
    renderStep();

    const user = await submitWithMismatch();
    await user.clear(screen.getByLabelText("Contraseña"));
    await user.type(screen.getByLabelText("Contraseña"), "supersecreta2");

    await waitFor(() =>
      expect(screen.getByLabelText("Repetir contraseña")).not.toHaveAccessibleDescription(),
    );
  });

  it("cada contraseña tiene su botón para verla", async () => {
    renderStep();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Repetir contraseña"), "supersecreta1");

    const toggles = screen.getAllByRole("button", { name: "Mostrar contraseña" });
    expect(toggles).toHaveLength(2);
    await user.click(toggles[1] as HTMLElement);

    expect(screen.getByLabelText("Repetir contraseña")).toHaveAttribute("type", "text");
    expect(screen.getByLabelText("Contraseña")).toHaveAttribute("type", "password");
  });
});

describe("AuthStep — signup abierto, sin código de invitación", () => {
  it("no muestra el campo del código y manda solo las credenciales", async () => {
    signUp.mockResolvedValue({ userId: "u1", token: "t1", refreshToken: "r1" });
    renderStep();

    expect(screen.queryByLabelText("CÓDIGO DE INVITACIÓN")).not.toBeInTheDocument();
    await fillAndSubmit();

    await waitFor(() => expect(signUp).toHaveBeenCalledTimes(1));
    expect(signUp.mock.calls[0]?.[0]).toEqual({
      email: "nueva@example.com",
      password: "supersecreta1",
    });
  });

  it("si la cuenta se creó pero el login falló, pasa al login con el email y sin la contraseña", async () => {
    signUp.mockRejectedValue(new SignupLoginError(new Error("network")));
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(SIGNUP_LOGIN_FAILED_COPY),
    );
    expectLoginScreen();
    expect(screen.getByLabelText("Email")).toHaveValue("nueva@example.com");
    const password = screen.getByLabelText("Contraseña");
    expect(password).toHaveValue("");
    expect(password).toHaveFocus();
  });

  it("un 403 con detail en objeto muestra su mensaje sin romper el form", async () => {
    signUp.mockRejectedValue(
      new ApiError(403, {
        detail: { code: "otro_motivo", message: "El registro está cerrado." },
      }),
    );
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByLabelText("Contraseña")).toHaveAccessibleDescription(
        "El registro está cerrado.",
      ),
    );
  });

  it("si el registro pide invitación, abre el campo del código con el aviso y el foco", async () => {
    signUp.mockRejectedValue(
      new ApiError(403, {
        detail: { code: "invite_required", message: "El registro pide un código." },
      }),
    );
    renderStep();
    expect(screen.queryByLabelText("Código de invitación")).not.toBeInTheDocument();

    await fillAndSubmit();

    const code = await screen.findByLabelText("Código de invitación");
    await waitFor(() =>
      expect(code).toHaveAccessibleDescription(INVITE_ERROR_COPY.invite_required),
    );
    expect(code).toHaveFocus();
  });

  it("el alta no ofrece el código de invitación de entrada", () => {
    renderStep();
    expect(screen.queryByRole("button", { name: /código de invitación/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Código de invitación")).not.toBeInTheDocument();
  });

  it("si el backend lo pide, manda el código que se escribe en el campo", async () => {
    signUp.mockRejectedValueOnce(
      new ApiError(403, {
        detail: { code: "invite_required", message: "El registro pide un código." },
      }),
    );
    signUp.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderStep();

    await fillAndSubmit(user);
    await user.type(await screen.findByLabelText("Código de invitación"), "  YNARA-BETA ");
    await user.click(screen.getByRole("button", { name: "Crear cuenta" }));

    await waitFor(() => expect(signUp).toHaveBeenCalledTimes(2));
    expect(signUp.mock.calls[1]?.[0]).toEqual({
      email: "nueva@example.com",
      password: "supersecreta1",
      inviteCode: "YNARA-BETA",
    });
  });

  it("el 409 de email duplicado va a la contraseña", async () => {
    signUp.mockRejectedValue(new ApiError(409, { detail: "email ya registrado" }));
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByLabelText("Contraseña")).toHaveAccessibleDescription(
        "email ya registrado",
      ),
    );
  });
});

const NOW = "2026-12-10T12:00:00Z";
function googleSession(overrides: { accountLinked?: boolean; onboardingCompleted?: boolean } = {}) {
  return {
    userId: "00000000-0000-4000-8000-000000000001",
    token: "acc-google",
    refreshToken: "ref-google",
    accountLinked: overrides.accountLinked ?? false,
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      email: "persona@gmail.com",
      display_name: null,
      is_ephemeral: false,
      onboarding_completed: overrides.onboardingCompleted ?? false,
      time_zone: "UTC",
      retention_sensitive_days: 180,
      preferences: {},
      created_at: NOW,
      updated_at: NOW,
      has_password: false,
      has_google: true,
    },
  };
}

describe("AuthStep — ingreso con Google (ADR-032 D1)", () => {
  it("sin Client ID no muestra el botón", () => {
    renderStep();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
  });

  it("con Client ID, una cuenta nueva entra y sigue el onboarding", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockResolvedValue(googleSession());
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    await waitFor(() => expect(useOnboardingStore.getState().authedToken).toBe("acc-google"));
    expect(logInWithGoogle).toHaveBeenCalledTimes(1);
    expect(useOnboardingStore.getState().authMode).toBe("login");
    expect(replace).not.toHaveBeenCalled();
  });

  it("si unió una cuenta con contraseña, lo explica antes de seguir y sin el form", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockResolvedValue(googleSession({ accountLinked: true }));
    renderStep();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Continuar con Google" }));

    expect(await screen.findByText(GOOGLE_ACCOUNT_LINKED_COPY)).toBeInTheDocument();
    // La contraseña ya no sirve: el form no queda a mano, y el foco va a «Seguir».
    expect(screen.queryByLabelText("Contraseña")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Seguir" })).toHaveFocus();
    expect(useOnboardingStore.getState().authedToken).toBeNull();
    await user.click(screen.getByRole("button", { name: "Seguir" }));
    expect(useOnboardingStore.getState().authedToken).toBe("acc-google");
  });

  it("un error no se reintenta solo: la credencial ya quedó usada", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockRejectedValue(new ApiError(503, { detail: "no disponible" }));
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    // Con reintento, el error recién se vería después del segundo llamado.
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(logInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it("si el me falla después de unir, el error avisa que la cuenta quedó unida", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockRejectedValue(new GoogleSignInIncompleteError(new Error("red"), true));
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(GOOGLE_ACCOUNT_LINKED_COPY);
  });

  it("un 409 muestra el copy por código y el reintento usa una credencial nueva", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockRejectedValueOnce(
      new ApiError(409, {
        detail: { code: "google_link_requires_password", message: "respaldo del backend" },
      }),
    );
    logInWithGoogle.mockResolvedValueOnce(googleSession());
    renderStep();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Continuar con Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      GOOGLE_SIGN_IN_CONFLICT_COPY.google_link_requires_password,
    );
    expect(screen.queryByText("respaldo del backend")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continuar con Google" }));
    await waitFor(() => expect(logInWithGoogle).toHaveBeenCalledTimes(2));
    expect(logInWithGoogle.mock.calls[0]?.[0]).not.toBe(logInWithGoogle.mock.calls[1]?.[0]);
  });
});

describe("AuthStep — quien vuelve entra directo a iniciar sesión", () => {
  it("en un navegador sin cuenta previa arranca en crear cuenta", () => {
    renderStep();
    expect(screen.getByRole("button", { name: "Crear cuenta" })).toHaveAttribute("type", "submit");
  });

  it("si en este navegador ya se usó una cuenta, arranca en iniciar sesión", () => {
    markKnownAccount();
    renderStep();

    expectLoginScreen();
    expect(screen.queryByLabelText("Repetir contraseña")).not.toBeInTheDocument();
  });

  it("quien vuelve igual puede pasar a crear una cuenta", async () => {
    markKnownAccount();
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Crear cuenta" }));

    expect(screen.getByLabelText("Repetir contraseña")).toBeInTheDocument();
  });

  it("en el servidor no dibuja ningún formulario: todavía no sabe cuál toca", () => {
    const html = renderToString(
      <QueryClientProvider client={new QueryClient()}>
        <AuthStep />
      </QueryClientProvider>,
    );

    expect(html).not.toContain("Crear cuenta");
    expect(html).not.toContain("Iniciar sesión");
  });

  it("crear la cuenta deja marcado el navegador", async () => {
    signUp.mockResolvedValue({ userId: "u1", token: "t1", refreshToken: "r1" });
    renderStep();

    await fillAndSubmit();

    await waitFor(() => expect(hasKnownAccount()).toBe(true));
  });

  it("también lo marca una cuenta que se creó aunque el login de después falle", async () => {
    signUp.mockRejectedValue(new SignupLoginError(new Error("network")));
    renderStep();

    await fillAndSubmit();

    await waitFor(() => expect(hasKnownAccount()).toBe(true));
  });

  it("un alta que no llegó a crear la cuenta no lo marca", async () => {
    signUp.mockRejectedValue(new ApiError(409, { detail: "email ya registrado" }));
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByLabelText("Contraseña")).toHaveAccessibleDescription(
        "email ya registrado",
      ),
    );
    expect(hasKnownAccount()).toBe(false);
  });

  it("iniciar sesión con la contraseña deja marcado el navegador", async () => {
    logIn.mockResolvedValue(googleSession());
    renderStep();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Iniciar sesión" }));
    await user.type(screen.getByLabelText("Email"), "persona@example.com");
    await user.type(screen.getByLabelText("Contraseña"), "supersecreta1");
    await user.click(screen.getByRole("button", { name: "Iniciar sesión" }));

    await waitFor(() => expect(hasKnownAccount()).toBe(true));
  });

  it("entrar con Google deja marcado el navegador", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
    logInWithGoogle.mockResolvedValue(googleSession());
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    await waitFor(() => expect(hasKnownAccount()).toBe(true));
  });
});

describe("AuthStep — la primera pantalla dice qué es Ynara", () => {
  it("el alta se presenta en una línea, antes del formulario", () => {
    renderStep();

    const presentacion = screen.getByText(/^Soy Ynara, tu asistente personal\./);
    const header = screen.getByRole("heading", { level: 1, name: "Creá tu cuenta" }).parentElement;
    expect(header).toContainElement(presentacion);
  });

  it("la privacidad arranca en corto, sin esconder que usa proveedores externos", () => {
    renderStep();

    const aviso = screen.getByText(/^Tu memoria es tuya/);
    expect(aviso).toHaveTextContent("proveedores externos");
    expect(aviso).toHaveTextContent("no entrenan con tus datos");
    // El detalle queda a un toque: de entrada no está.
    expect(aviso).not.toHaveTextContent("la podés exportar");
    expect(screen.getByRole("button", { name: "Ver más" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("«Ver más» abre el texto completo en el mismo lugar, y «Ver menos» lo vuelve a cerrar", async () => {
    renderStep();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Ver más" }));

    const completo = screen.getByText(/^Tu memoria es tuya/);
    expect(completo).toHaveTextContent(
      "Tu memoria es tuya: la podés exportar, y nuestras charlas, sus resúmenes y los hechos que aprendo de vos se guardan cifrados. Para responderte uso modelos de proveedores externos: les paso solo lo necesario, y solo trabajo con los que no entrenan con tus datos.",
    );
    const cerrar = screen.getByRole("button", { name: "Ver menos" });
    expect(cerrar).toHaveAttribute("aria-expanded", "true");
    expect(cerrar).toHaveAttribute("aria-controls", completo.id);
    // El foco no se pierde al cambiar el texto del botón.
    expect(cerrar).toHaveFocus();
    // La política completa, en otra pestaña para no perder lo cargado.
    const politica = screen.getByRole("link", { name: "Política de privacidad" });
    expect(politica).toHaveAttribute("href", "/privacidad");
    expect(politica).toHaveAttribute("target", "_blank");

    await user.click(cerrar);

    expect(screen.getByText(/^Tu memoria es tuya/)).not.toHaveTextContent("la podés exportar");
    expect(screen.getByRole("button", { name: "Ver más" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Política de privacidad" })).not.toBeInTheDocument();
  });

  it("abrir el aviso no manda el formulario", async () => {
    renderStep();

    await userEvent.setup().click(screen.getByRole("button", { name: "Ver más" }));

    expect(signUp).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("quien inicia sesión no ve la presentación ni el aviso: ya tiene cuenta", () => {
    markKnownAccount();
    renderStep();

    expectLoginScreen();
    expect(screen.queryByText(/^Soy Ynara/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver más" })).not.toBeInTheDocument();
  });
});
