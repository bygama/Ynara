import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import {
  INVITE_ERROR_COPY,
  SIGNUP_LOGIN_FAILED_COPY,
  SignupLoginError,
} from "@ynara/core/features/auth";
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

async function fillAndSubmit(inviteCode: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("EMAIL"), "nueva@example.com");
  await user.type(screen.getByLabelText("CONTRASEÑA"), "supersecreta1");
  if (inviteCode) await user.type(screen.getByLabelText("CÓDIGO DE INVITACIÓN"), inviteCode);
  await user.click(screen.getByRole("button", { name: "Crear cuenta" }));
}

describe("AuthStep — signup con código de invitación", () => {
  it("manda el código junto con las credenciales", async () => {
    signUp.mockResolvedValue({ userId: "u1", token: "t1", refreshToken: "r1" });
    renderStep();

    await fillAndSubmit("beta-1");

    await waitFor(() => expect(signUp).toHaveBeenCalledTimes(1));
    expect(signUp.mock.calls[0]?.[0]).toMatchObject({
      email: "nueva@example.com",
      password: "supersecreta1",
      inviteCode: "beta-1",
    });
  });

  it.each([
    "invite_required",
    "invite_invalid",
    "invite_exhausted",
    "invite_expired",
  ] as const)("muestra el error %s en el campo del código", async (code) => {
    signUp.mockRejectedValue(
      new ApiError(403, { detail: { code, message: "respaldo del backend" } }),
    );
    renderStep();

    await fillAndSubmit(code === "invite_required" ? "" : "BETA-1");

    const field = screen.getByLabelText("CÓDIGO DE INVITACIÓN");
    await waitFor(() => expect(field).toHaveAccessibleDescription(INVITE_ERROR_COPY[code]));
    expect(screen.queryByText("respaldo del backend")).not.toBeInTheDocument();
  });

  it("si la cuenta se creó pero el login falló, pasa al login con el email y sin la contraseña", async () => {
    signUp.mockRejectedValue(new SignupLoginError(new Error("network")));
    renderStep();

    await fillAndSubmit("BETA-1");

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(SIGNUP_LOGIN_FAILED_COPY),
    );
    expect(screen.getByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.getByLabelText("EMAIL")).toHaveValue("nueva@example.com");
    const password = screen.getByLabelText("CONTRASEÑA");
    expect(password).toHaveValue("");
    expect(password).toHaveFocus();
  });

  it("el 409 de email duplicado sigue yendo a la contraseña", async () => {
    signUp.mockRejectedValue(new ApiError(409, { detail: "email ya registrado" }));
    renderStep();

    await fillAndSubmit("BETA-1");

    await waitFor(() =>
      expect(screen.getByLabelText("CONTRASEÑA")).toHaveAccessibleDescription(
        "email ya registrado",
      ),
    );
    expect(screen.getByLabelText("CÓDIGO DE INVITACIÓN")).not.toHaveAccessibleDescription(
      INVITE_ERROR_COPY.invite_invalid,
    );
  });
});
