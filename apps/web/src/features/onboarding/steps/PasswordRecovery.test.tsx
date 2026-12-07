import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import {
  PASSWORD_RESET_DONE_COPY,
  PASSWORD_RESET_INVALID_CODE_COPY,
  PASSWORD_RESET_RESENT_COPY,
  PASSWORD_RESET_SENT_COPY,
} from "@ynara/core/features/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Se aíslan las dos llamadas de la recuperación: el resto de core es el real.
const requestPasswordReset = vi.hoisted(() => vi.fn());
const resetPassword = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/auth")>()),
  requestPasswordReset,
  resetPassword,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_API_URL: "http://localhost:8080",
    NEXT_PUBLIC_ENABLE_MOCKS: false,
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: undefined,
  },
  shouldEnableMocks: false,
}));

const { AuthStep } = await import("./AuthStep");

const EMAIL = "persona@ejemplo.com";

beforeEach(() => {
  requestPasswordReset.mockReset();
  requestPasswordReset.mockResolvedValue(undefined);
  resetPassword.mockReset();
  resetPassword.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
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

/** Del alta al login, escribe el mail y abre la recuperación. */
async function openRecovery(user: ReturnType<typeof userEvent.setup>) {
  renderStep();
  await user.click(screen.getByRole("button", { name: "Iniciar sesión" }));
  await user.type(screen.getByLabelText("Email"), EMAIL);
  await user.click(screen.getByRole("button", { name: "¿Te olvidaste la contraseña?" }));
}

async function requestCode(user: ReturnType<typeof userEvent.setup>) {
  await openRecovery(user);
  await user.click(screen.getByRole("button", { name: "Mandarme un código" }));
  await screen.findByText(PASSWORD_RESET_SENT_COPY);
}

describe("Recuperar la contraseña por mail (ADR-034 D6)", () => {
  it("el link del login lleva al pedido con el mail ya escrito", async () => {
    const user = userEvent.setup();
    await openRecovery(user);

    expect(screen.getByRole("heading", { name: "Recuperá tu contraseña" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue(EMAIL);
  });

  it("después de pedir el código muestra el aviso neutro y el form del código", async () => {
    const user = userEvent.setup();
    await requestCode(user);

    expect(requestPasswordReset).toHaveBeenCalledWith(EMAIL);
    expect(screen.getByLabelText("Código")).toBeInTheDocument();
    expect(screen.getByLabelText("Contraseña nueva")).toBeInTheDocument();
  });

  it.each(["1234", "ABCD0345"])("un código sin forma (%s) no sale al backend", async (code) => {
    const user = userEvent.setup();
    await requestCode(user);

    await user.type(screen.getByLabelText("Código"), code);
    await user.type(screen.getByLabelText("Contraseña nueva"), "nueva-clave-77");
    await user.click(screen.getByRole("button", { name: "Cambiar contraseña" }));

    expect(await screen.findByText(/sin 0, O, 1, I ni L/)).toBeInTheDocument();
    expect(resetPassword).not.toHaveBeenCalled();
  });

  it("el aviso neutro describe el campo del código, que tiene el foco", async () => {
    const user = userEvent.setup();
    await requestCode(user);

    const code = screen.getByLabelText("Código");
    expect(code).toHaveFocus();
    expect(code).toHaveAccessibleDescription(expect.stringContaining(PASSWORD_RESET_SENT_COPY));
  });

  it("con el código cambia la contraseña y vuelve al login con el mail y el aviso", async () => {
    const user = userEvent.setup();
    await requestCode(user);

    await user.type(screen.getByLabelText("Código"), "abcd-2345");
    await user.type(screen.getByLabelText("Contraseña nueva"), "nueva-clave-77");
    await user.click(screen.getByRole("button", { name: "Cambiar contraseña" }));

    await waitFor(() =>
      expect(resetPassword).toHaveBeenCalledWith({
        email: EMAIL,
        code: "abcd-2345",
        newPassword: "nueva-clave-77",
      }),
    );
    expect(await screen.findByText(PASSWORD_RESET_DONE_COPY)).toBeInTheDocument();
    expectLoginScreen();
    expect(screen.getByLabelText("Email")).toHaveValue(EMAIL);
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
  });

  it("un 400 marca el código", async () => {
    resetPassword.mockRejectedValue(new ApiError(400, { detail: "codigo invalido o vencido" }));
    const user = userEvent.setup();
    await requestCode(user);

    await user.type(screen.getByLabelText("Código"), "ABCD2345");
    await user.type(screen.getByLabelText("Contraseña nueva"), "nueva-clave-77");
    await user.click(screen.getByRole("button", { name: "Cambiar contraseña" }));

    expect(await screen.findByText(PASSWORD_RESET_INVALID_CODE_COPY)).toBeInTheDocument();
    expect(screen.getByLabelText("Código")).toHaveAttribute("aria-invalid", "true");
  });

  it("un 422 de la contraseña nueva la marca a ella", async () => {
    resetPassword.mockRejectedValue(
      new ApiError(422, { detail: [{ type: "value_error", loc: ["body", "new_password"] }] }),
    );
    const user = userEvent.setup();
    await requestCode(user);

    await user.type(screen.getByLabelText("Código"), "ABCD2345");
    await user.type(screen.getByLabelText("Contraseña nueva"), "persona-12345");
    await user.click(screen.getByRole("button", { name: "Cambiar contraseña" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Contraseña nueva")).toHaveAttribute("aria-invalid", "true"),
    );
    expect(screen.getByLabelText("Código")).not.toHaveAttribute("aria-invalid");
  });

  it("un 503 en el cambio va al error del form", async () => {
    resetPassword.mockRejectedValue(new ApiError(503, null));
    const user = userEvent.setup();
    await requestCode(user);

    await user.type(screen.getByLabelText("Código"), "ABCD2345");
    await user.type(screen.getByLabelText("Contraseña nueva"), "nueva-clave-77");
    await user.click(screen.getByRole("button", { name: "Cambiar contraseña" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("no está disponible");
  });

  it("un 503 al pedir el código avisa que no está disponible", async () => {
    requestPasswordReset.mockRejectedValue(new ApiError(503, null));
    const user = userEvent.setup();
    await openRecovery(user);

    await user.click(screen.getByRole("button", { name: "Mandarme un código" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("no está disponible");
    expect(screen.queryByLabelText("Código")).not.toBeInTheDocument();
  });

  it("«Mandar otro código» espera un minuto y vuelve a pedirlo para el mismo mail", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await requestCode(user);
    await user.type(screen.getByLabelText("Código"), "ABCD2345");

    // Recién pedido: el botón espera, así un doble clic no invalida el código que llegó.
    expect(screen.getByRole("button", { name: /Mandar otro código en \d+ s/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    await user.click(screen.getByRole("button", { name: "Mandar otro código" }));

    expect(await screen.findByText(PASSWORD_RESET_RESENT_COPY)).toBeInTheDocument();
    expect(requestPasswordReset).toHaveBeenCalledTimes(2);
    expect(requestPasswordReset).toHaveBeenLastCalledWith(EMAIL);
    // El código escrito ya no sirve, y la espera arranca de nuevo.
    expect(screen.getByLabelText("Código")).toHaveValue("");
    expect(screen.getByRole("button", { name: /Mandar otro código en \d+ s/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("«Volver» desde el código y otra vez al link vuelve al código sin pedir otro", async () => {
    const user = userEvent.setup();
    await requestCode(user);

    await user.click(screen.getByRole("button", { name: "Volver" }));
    expect(screen.getByLabelText("Email")).toHaveValue(EMAIL);
    expect(screen.queryByText(PASSWORD_RESET_DONE_COPY)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "¿Te olvidaste la contraseña?" }));

    expect(screen.getByLabelText("Código")).toBeInTheDocument();
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  });

  it("«Ya tengo un código» pasa al código sin pedir uno nuevo", async () => {
    const user = userEvent.setup();
    await openRecovery(user);

    await user.click(screen.getByRole("button", { name: "Ya tengo un código" }));

    expect(screen.getByLabelText("Código")).toBeInTheDocument();
    expect(screen.getByText(EMAIL)).toBeInTheDocument();
    expect(requestPasswordReset).not.toHaveBeenCalled();
    // Sin un pedido reciente, no hay espera para pedir otro.
    expect(screen.getByRole("button", { name: "Mandar otro código" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  });

  it("«Usar otro mail» vuelve al pedido con el mail usado", async () => {
    const user = userEvent.setup();
    await requestCode(user);

    await user.click(screen.getByRole("button", { name: "Usar otro mail" }));

    expect(screen.getByRole("heading", { name: "Recuperá tu contraseña" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue(EMAIL);
  });

  it("«Volver» desde el pedido lleva al login sin perder el mail", async () => {
    const user = userEvent.setup();
    await openRecovery(user);

    await user.click(screen.getByRole("button", { name: "Volver" }));

    expectLoginScreen();
    expect(screen.getByLabelText("Email")).toHaveValue(EMAIL);
    expect(screen.queryByText(PASSWORD_RESET_DONE_COPY)).not.toBeInTheDocument();
  });
});

describe("Recuperar la contraseña — pedidos que cuidan el tope por hora", () => {
  it("un 429 al mandar otro código frena el botón lo que dice el Retry-After y deja el código", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await requestCode(user);
    await user.type(screen.getByLabelText("Código"), "ABCD2345");
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    requestPasswordReset.mockRejectedValueOnce(
      new ApiError(429, null, undefined, new Headers({ "Retry-After": "600" })),
    );

    await user.click(screen.getByRole("button", { name: "Mandar otro código" }));

    expect(await screen.findByText(/Probá de nuevo en 10 minutos/)).toBeInTheDocument();
    const waiting = screen.getByRole("button", { name: "Mandar otro código en 10 min" });
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    await user.click(waiting);
    expect(requestPasswordReset).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Código")).toHaveValue("ABCD2345");
  });

  it("un doble clic en «Mandarme un código» manda un solo pedido", async () => {
    let finish: () => void = () => {};
    requestPasswordReset.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    await openRecovery(user);

    await user.dblClick(screen.getByRole("button", { name: "Mandarme un código" }));
    act(() => finish());

    await screen.findByText(PASSWORD_RESET_SENT_COPY);
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  });

  it("con un código pedido, el link con otro mail escrito arranca un pedido para ese mail", async () => {
    const user = userEvent.setup();
    await requestCode(user);
    await user.click(screen.getByRole("button", { name: "Volver" }));

    const email = screen.getByLabelText("Email");
    await user.clear(email);
    await user.type(email, "otra@ejemplo.com");
    await user.click(screen.getByRole("button", { name: "¿Te olvidaste la contraseña?" }));

    expect(screen.getByRole("heading", { name: "Recuperá tu contraseña" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("otra@ejemplo.com");
  });

  it("un 429 en el primer pedido frena «Mandarme un código» hasta el Retry-After", async () => {
    requestPasswordReset.mockRejectedValueOnce(
      new ApiError(429, null, undefined, new Headers({ "Retry-After": "300" })),
    );
    const user = userEvent.setup();
    await openRecovery(user);

    await user.click(screen.getByRole("button", { name: "Mandarme un código" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("en 5 minutos");

    const waiting = screen.getByRole("button", { name: "Mandarme un código en 5 min" });
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    await user.click(waiting);
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  });
});
