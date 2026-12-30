import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { ABOUT_PATH, useAboutLaterStore } from "@/features/onboarding/aboutLater";
import type { UserOut } from "@/features/profile/api";
import { useUserStore } from "@/stores/user";

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "id.apps.example" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post, patch: vi.fn() },
}));

const restore = vi.hoisted(() => vi.fn());
vi.mock("@/features/push/usePush", () => ({ restorePush: restore }));
const logOut = vi.hoisted(() => vi.fn(async (_token: string) => undefined));
vi.mock("@ynara/core/features/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/auth")>()),
  logOut,
}));
vi.mock("@/lib/session", () => ({ clearWebSession: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// El botón real lo dibuja Google: el doble entrega una credencial atada al desafío.
vi.mock("@/components/GoogleSignInButton", () => ({
  GoogleSignInButton: ({
    nonce,
    onCredential,
  }: {
    nonce?: string;
    onCredential: (credential: string) => void;
  }) => (
    <button type="button" onClick={() => onCredential(`cred-${nonce}`)}>
      Continuar con Google
    </button>
  ),
}));

const { VosAccountGroup, signInText } = await import("./VosAccountGroup");

const TOKENS = {
  access_token: "nuevo",
  refresh_token: "nuevo-r",
  token_type: "bearer",
  expires_in: 900,
};
const GOOD = "caballo-verde-42";

const user = (over: Partial<UserOut> = {}) =>
  ({ email: "ana@ynara.test", has_password: true, has_google: false, ...over }) as UserOut;

function renderGroup(me: UserOut | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (value: UserOut | undefined) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <VosAccountGroup me={value} />
      </ToastProvider>
    </QueryClientProvider>
  );
  const view = render(ui(me));
  return { client, update: (value: UserOut) => view.rerender(ui(value)) };
}

const field = (label: string) => screen.getByLabelText(label, { selector: "input" });

async function openChange() {
  await userEvent.click(screen.getByRole("button", { name: "Cambiar la contraseña" }));
  return screen.getByRole("dialog", { name: "Cambiar la contraseña" });
}

/** El botón de la hoja (la fila del nombre tiene otro «Guardar»). */
const save = () =>
  userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Guardar" }));

async function fill(label: string, value: string) {
  await userEvent.click(field(label));
  await userEvent.paste(value);
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
  post.mockReset().mockResolvedValue(TOKENS);
  restore.mockReset().mockResolvedValue(true);
  logOut.mockClear();
  localStorage.clear();
  useUserStore.setState({
    userId: "u1",
    token: "viejo",
    refreshToken: "viejo-r",
    displayName: "Ana",
  });
});

describe("con qué se entra", () => {
  it("dice el mail y cómo se entra", () => {
    renderGroup(user());
    expect(screen.getByText("ana@ynara.test")).toBeInTheDocument();
    expect(screen.getByText(/Entrás con tu contraseña\./)).toBeInTheDocument();
    expect(signInText({ has_password: false, has_google: true })).toBe("Entrás con Google.");
    expect(signInText({ has_password: true, has_google: true })).toBe(
      "Entrás con tu contraseña o con Google.",
    );
  });

  it("sin la cuenta no ofrece lo que depende de ella, pero sí cerrar sesión", () => {
    renderGroup(undefined);
    expect(screen.queryByText("Mail y contraseña")).toBeNull();
    expect(screen.getByRole("button", { name: "Cerrar sesión" })).toBeEnabled();
  });
});

describe("contame de vos", () => {
  it("se ofrece solo a quien todavía no contó nada", () => {
    useUserStore.setState({ userId: "u1" });
    useAboutLaterStore.setState({ pending: [] });
    const { update } = renderGroup(user());
    expect(screen.queryByRole("link", { name: "Contar de vos" })).toBeNull();
    act(() => useAboutLaterStore.getState().add("u1"));
    update(user());
    expect(screen.getByRole("link", { name: "Contar de vos" })).toHaveAttribute("href", ABOUT_PATH);
    act(() => useAboutLaterStore.getState().remove("u1"));
  });
});

describe("cambiar la contraseña", () => {
  it("el formulario le sirve al gestor de contraseñas", async () => {
    renderGroup(user());
    const dialog = await openChange();
    const username = dialog.querySelector<HTMLInputElement>('[autocomplete="username"]');
    expect(username?.value).toBe("ana@ynara.test");
    expect(username?.type).not.toBe("hidden");
    expect(username?.disabled).toBe(false);
    expect(field("Contraseña actual")).toHaveAttribute("autocomplete", "current-password");
    expect(field("Contraseña nueva")).toHaveAttribute("autocomplete", "new-password");
    expect(username?.form).toBe((field("Contraseña nueva") as HTMLInputElement).form);
  });

  it("la cambia, guarda los tokens nuevos, vuelve a suscribir los avisos y cierra", async () => {
    renderGroup(user());
    const dialog = await openChange();
    await fill("Contraseña actual", "la-de-antes-1");
    await fill("Contraseña nueva", GOOD);
    await save();

    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
    expect(post).toHaveBeenCalledWith(
      "/v1/auth/password/change",
      { current_password: "la-de-antes-1", new_password: GOOD },
      { changesSession: true },
    );
    expect(useUserStore.getState()).toMatchObject({ token: "nuevo", refreshToken: "nuevo-r" });
    expect(restore).toHaveBeenCalledTimes(1);
    expect((await screen.findAllByText(/Contraseña cambiada/)).length).toBeGreaterThan(0);
  });

  it("una nueva que no cumple no sale: lo dice en su campo, con el foco ahí", async () => {
    renderGroup(user());
    await openChange();
    await fill("Contraseña actual", "la-de-antes-1");
    await fill("Contraseña nueva", "corta1");
    await save();
    await waitFor(() => expect(field("Contraseña nueva")).toHaveAttribute("aria-invalid", "true"));
    await waitFor(() => expect(field("Contraseña nueva")).toHaveFocus());
    expect(post).not.toHaveBeenCalled();
  });

  it("con la actual mal, lo dice en ese campo y no cambia nada", async () => {
    post.mockRejectedValue(new ApiError(403, {}));
    renderGroup(user());
    await openChange();
    await fill("Contraseña actual", "otra-cosa-1");
    await fill("Contraseña nueva", GOOD);
    await save();
    expect(await screen.findByText("Esa no es tu contraseña actual.")).toBeInTheDocument();
    await waitFor(() => expect(field("Contraseña actual")).toHaveFocus());
    expect(useUserStore.getState().token).toBe("viejo");
    expect(restore).not.toHaveBeenCalled();
  });

  it("mientras guarda no se cierra ni manda otra; sin conexión lo dice", async () => {
    let fail: (error: unknown) => void = () => {};
    post.mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    renderGroup(user());
    const dialog = await openChange();
    await fill("Contraseña actual", "la-de-antes-1");
    await fill("Contraseña nueva", GOOD);
    await save();
    await save();
    expect(post).toHaveBeenCalledTimes(1);

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    (dialog as HTMLDialogElement).open = false;
    fireEvent(dialog, new Event("close"));
    expect(dialog).toHaveAttribute("open");

    fail(new TypeError("Failed to fetch"));
    expect(await screen.findByText(/no sé si llegó a guardarse/)).toHaveAttribute("role", "alert");
    expect(field("Contraseña nueva")).toHaveValue(GOOD);
  });

  it("al cerrar no queda nada escrito, ni las contraseñas en la caché", async () => {
    post.mockRejectedValue(new ApiError(403, {}));
    const { client } = renderGroup(user());
    const dialog = await openChange();
    await fill("Contraseña actual", "otra-cosa-1");
    await fill("Contraseña nueva", GOOD);
    await save();
    await screen.findByText("Esa no es tu contraseña actual.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    await openChange();
    expect(field("Contraseña actual")).toHaveValue("");
    expect(field("Contraseña nueva")).toHaveValue("");
    expect(screen.queryByText("Esa no es tu contraseña actual.")).toBeNull();
  });
});

describe("cambiar o crear la contraseña y que entre otra cuenta en otra pestaña", () => {
  const enterOther = () =>
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({ state: { userId: "u2", token: "b1", refreshToken: "b-r1" }, version: 0 }),
    );
  const revoked = async () => {
    await waitFor(() => expect(logOut).toHaveBeenCalledWith("nuevo"));
    expect(useUserStore.getState()).toMatchObject({ userId: "u2", token: "b1" });
    expect(restore).not.toHaveBeenCalled();
    expect(screen.queryByText(/no sé si llegó|No pude/)).toBeNull();
  };

  it("cambiarla: no guarda los tokens, los revoca", async () => {
    post.mockImplementation(async () => {
      enterOther();
      return TOKENS;
    });
    renderGroup(user());
    await openChange();
    await fill("Contraseña actual", "vieja-clave-1");
    await fill("Contraseña nueva", GOOD);
    await save();
    await revoked();
  });

  it("crearla: igual", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { nonce: "n1" };
      enterOther();
      return TOKENS;
    });
    renderGroup(user({ has_password: false, has_google: true }));
    await userEvent.click(screen.getByRole("button", { name: "Crear una contraseña" }));
    await fill("Contraseña nueva", GOOD);
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Continuar con Google" }));
    await revoked();
  });
});

describe("crear la contraseña (cuenta de Google)", () => {
  const google = user({ has_password: false, has_google: true });

  beforeEach(() => {
    post.mockImplementation(async (path: string) =>
      path.endsWith("/challenge") ? { nonce: "n1" } : TOKENS,
    );
  });

  async function openCreate() {
    await userEvent.click(screen.getByRole("button", { name: "Crear una contraseña" }));
    return screen.getByRole("dialog", { name: "Crear una contraseña" });
  }

  it("primero la contraseña revisada y recién ahí Google, que confirma y la guarda", async () => {
    const { update } = renderGroup(google);
    const dialog = await openCreate();
    await fill("Contraseña nueva", "corta1");
    await userEvent.keyboard("{Enter}");
    expect(field("Contraseña nueva")).toHaveAttribute("aria-invalid", "true");
    expect(post).not.toHaveBeenCalled();

    await userEvent.clear(field("Contraseña nueva"));
    await fill("Contraseña nueva", GOOD);
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "Confirmar con Google" })).toHaveFocus();
    await userEvent.click(await screen.findByRole("button", { name: "Continuar con Google" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/v1/auth/password/set",
        { google_credential: "cred-n1", new_password: GOOD },
        { changesSession: true },
      ),
    );
    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
    expect(useUserStore.getState().token).toBe("nuevo");
    expect(restore).toHaveBeenCalledTimes(1);

    // La cuenta ya tiene contraseña: la fila pasa a ofrecer cambiarla.
    update(user({ has_google: true }));
    expect(screen.getByRole("button", { name: "Cambiar la contraseña" })).toBeInTheDocument();
  });

  it("si el backend la rechaza, vuelve a la contraseña con el motivo", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { nonce: "n1" };
      throw new ApiError(422, {});
    });
    renderGroup(google);
    await openCreate();
    await fill("Contraseña nueva", GOOD);
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Continuar con Google" }));
    await waitFor(() => expect(field("Contraseña nueva")).toHaveAttribute("aria-invalid", "true"));
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).toBeNull();
    expect(screen.getByRole("button", { name: "Seguir" })).toBeInTheDocument();
  });

  it("si Google no confirma, lo dice y pide otro desafío", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { nonce: "n1" };
      throw new ApiError(403, {});
    });
    renderGroup(google);
    await openCreate();
    await fill("Contraseña nueva", GOOD);
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Continuar con Google" }));
    expect(await screen.findByText(/No pude confirmar con Google/)).toBeInTheDocument();
    await waitFor(() =>
      expect(post.mock.calls.filter(([path]) => path.endsWith("/challenge"))).toHaveLength(2),
    );
  });

  it("sin Google disponible lo dice y no pide el desafío", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderGroup(google);
    await openCreate();
    await fill("Contraseña nueva", GOOD);
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText(/no está disponible ahora/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("cerrar las otras sesiones", () => {
  const ask = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Cerrar las de otros dispositivos" }));
    const modal = screen.getByRole("alertdialog", { name: "¿Cerrar las otras sesiones?" });
    await userEvent.click(within(modal).getByRole("button", { name: "Cerrar las otras" }));
  };

  it("pregunta antes; después guarda los tokens nuevos y vuelve a suscribir los avisos", async () => {
    renderGroup(user());
    await userEvent.click(screen.getByRole("button", { name: "Cerrar las de otros dispositivos" }));
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await ask();
    await waitFor(() => expect(useUserStore.getState().token).toBe("nuevo"));
    expect(post).toHaveBeenCalledWith(
      "/v1/auth/sessions/revoke-others",
      { refresh_token: "viejo-r" },
      { changesSession: true },
    );
    expect(restore).toHaveBeenCalledTimes(1);
    expect(
      (await screen.findAllByText("Listo, cerré tu sesión en los otros dispositivos.")).length,
    ).toBeGreaterThan(0);
  });

  /** Pide cerrar las otras y deja la respuesta en el aire: contesta con lo que devuelve. */
  async function askAndWait() {
    let answer: (tokens: typeof TOKENS) => void = () => {};
    post.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderGroup(user());
    await ask();
    await waitFor(() => expect(post).toHaveBeenCalled());
    return () => act(async () => answer(TOKENS));
  }

  const otherTab = (state: object) =>
    localStorage.setItem("ynara.user", JSON.stringify({ state, version: 0 }));

  it("mientras las cierra no se puede salir ni cambiar la contraseña", async () => {
    const answer = await askAndWait();
    await userEvent.click(screen.getByRole("button", { name: "Cambiar la contraseña" }));
    expect(screen.queryByRole("dialog", { name: /contraseña/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Cerrar sesión" })).toBeDisabled();
    await answer();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cerrar sesión" })).toBeEnabled(),
    );
  });

  it.each([
    ["salió", () => useUserStore.getState().reset(), null, null],
    [
      "entró otra cuenta",
      () => useUserStore.getState().setAuth({ userId: "u2", token: "b1", refreshToken: "b-r1" }),
      "u2",
      "b1",
    ],
    [
      "entró otra cuenta en otra pestaña",
      () => otherTab({ userId: "u2", token: "b1", refreshToken: "b-r1" }),
      "u2",
      "b1",
    ],
    [
      "salió en otra pestaña",
      () => otherTab({ userId: null, token: null, refreshToken: null }),
      null,
      null,
    ],
  ])("si mientras tanto %s, no guarda los tokens: los revoca", async (_, leave, userId, token) => {
    const answer = await askAndWait();
    act(leave);
    await answer();
    await waitFor(() => expect(logOut).toHaveBeenCalledWith("nuevo"));
    expect(useUserStore.getState()).toMatchObject({ userId, token });
    expect(restore).not.toHaveBeenCalled();
    expect(screen.queryByText(/cerré tu sesión|no anduvo/)).toBeNull();
  });

  it("si la sesión solo se renovó en el medio, los guarda igual", async () => {
    const answer = await askAndWait();
    act(() => useUserStore.getState().setTokens({ token: "a2", refreshToken: "a-r2" }));
    await answer();
    await waitFor(() => expect(useUserStore.getState().token).toBe("nuevo"));
    expect(logOut).not.toHaveBeenCalled();
  });

  it("si los avisos no vuelven, lo dice", async () => {
    restore.mockResolvedValue(false);
    renderGroup(user());
    await ask();
    expect(
      (await screen.findAllByText(/No pude volver a prender los avisos acá/)).length,
    ).toBeGreaterThan(0);
  });

  it("si el backend no reconoce esta sesión, no cierra nada y dice qué hacer", async () => {
    post.mockRejectedValue(new ApiError(403, {}));
    renderGroup(user());
    await ask();
    expect((await screen.findAllByText(/volvé a entrar/)).length).toBeGreaterThan(0);
    expect(useUserStore.getState().token).toBe("viejo");
    expect(restore).not.toHaveBeenCalled();
  });

  it("si no pudo, lo dice y la sesión de acá sigue", async () => {
    post.mockRejectedValue(new ApiError(503, {}));
    renderGroup(user());
    await ask();
    expect((await screen.findAllByText(/no cambió nada/)).length).toBeGreaterThan(0);
    expect(useUserStore.getState().token).toBe("viejo");
    expect(restore).not.toHaveBeenCalled();
  });
});
