import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { SIGNUP_LOGIN_FAILED_COPY, SignupLoginError } from "@ynara/core/features/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

// signUp real pega a /register + /token; acá se aísla el form del signup.
const signUp = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/auth")>()),
  signUp,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const { AuthStep } = await import("./AuthStep");

beforeEach(() => {
  signUp.mockReset();
});

function renderStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthStep />
    </QueryClientProvider>,
  );
}

async function fillAndSubmit() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("EMAIL"), "nueva@example.com");
  await user.type(screen.getByLabelText("CONTRASEÑA"), "supersecreta1");
  await user.click(screen.getByRole("button", { name: "Crear cuenta" }));
}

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
    expect(screen.getByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.getByLabelText("EMAIL")).toHaveValue("nueva@example.com");
    const password = screen.getByLabelText("CONTRASEÑA");
    expect(password).toHaveValue("");
    expect(password).toHaveFocus();
  });

  it("un 403 con detail en objeto muestra su mensaje sin romper el form", async () => {
    signUp.mockRejectedValue(
      new ApiError(403, {
        detail: { code: "invite_required", message: "El registro pide un código." },
      }),
    );
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByLabelText("CONTRASEÑA")).toHaveAccessibleDescription(
        "El registro pide un código.",
      ),
    );
  });

  it("el 409 de email duplicado va a la contraseña", async () => {
    signUp.mockRejectedValue(new ApiError(409, { detail: "email ya registrado" }));
    renderStep();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByLabelText("CONTRASEÑA")).toHaveAccessibleDescription(
        "email ya registrado",
      ),
    );
  });
});
