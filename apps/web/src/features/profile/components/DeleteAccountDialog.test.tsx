import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// La mutation real vive en @ynara/core; acá se aísla el comportamiento del dialog.
const deleteAccount = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
  reset: vi.fn(),
}));
// Cómo entra la cuenta (`GET /v1/auth/me`): por default, con contraseña.
const me = vi.hoisted(() => ({
  data: { has_password: true, has_google: false } as
    | { has_password: boolean; has_google: boolean }
    | undefined,
  isError: false,
  refetch: vi.fn(),
}));
// Desafío del borrado con Google: el `nonce` que se le pasa al botón. `enabled` queda en
// `false` si el dialog nunca lo pidió.
const challenge = vi.hoisted(() => ({
  data: undefined as { nonce: string } | undefined,
  dataUpdatedAt: 0,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  enabled: false,
}));
vi.mock("@/features/profile/api", () => ({
  DELETE_CHALLENGE_REFRESH_MS: 4 * 60_000,
  DELETE_CHALLENGE_TTL_MS: 5 * 60_000,
  useDeleteAccount: () => deleteAccount,
  useMe: () => me,
  useDeleteChallenge: ({ enabled }: { enabled: boolean }) => {
    challenge.enabled = enabled;
    return challenge;
  },
}));

const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "id.apps.example" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));

// El botón real lo dibuja Google: el doble muestra el nonce y entrega una credencial.
vi.mock("@/components/GoogleSignInButton", () => ({
  GoogleSignInButton: ({
    nonce,
    onCredential,
  }: {
    nonce?: string;
    onCredential: (credential: string) => void;
  }) => (
    <button type="button" data-nonce={nonce} onClick={() => onCredential(`cred-${nonce}`)}>
      Continuar con Google
    </button>
  ),
}));

const clearWebSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ clearWebSession }));

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { DeleteAccountDialog, deleteAccountErrorMessage } = await import("./DeleteAccountDialog");
const { hasKnownAccount, markKnownAccount } = await import("@/lib/knownAccount");

// jsdom no implementa showModal/close del <dialog> (Sheet).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  me.data = { has_password: true, has_google: false };
  me.isError = false;
  me.refetch = vi.fn();
  challenge.data = undefined;
  challenge.dataUpdatedAt = 0;
  challenge.isError = false;
  challenge.isFetching = false;
  challenge.refetch = vi.fn();
  challenge.enabled = false;
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "id.apps.example";
  deleteAccount.mutateAsync = vi.fn().mockResolvedValue(undefined);
  deleteAccount.reset = vi.fn();
  deleteAccount.isPending = false;
  clearWebSession.mockClear();
  push.mockClear();
});

function renderDialog(onClose = vi.fn()) {
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <DeleteAccountDialog open onClose={onClose} />
    </QueryClientProvider>,
  );
  return { queryClient, onClose };
}

function passwordInput() {
  return screen.getByLabelText("Tu contraseña") as HTMLInputElement;
}
function confirmButton() {
  return screen.getByRole("button", { name: "Borrar tu cuenta" });
}
function dialogNode() {
  const node = document.querySelector("dialog");
  if (!node) throw new Error("sin <dialog>");
  return node;
}
/** Una request que queda pendiente hasta que el test la resuelve o la rechaza. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("DeleteAccountDialog", () => {
  it("explica qué se borra, que no se deshace y sugiere bajar los datos", () => {
    renderDialog();
    expect(screen.getByText(/no se puede deshacer/i)).toBeInTheDocument();
    expect(
      screen.getByText(/tu cuenta, tu memoria, tus charlas, tu agenda, tus tareas/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/descargá todos tus datos/i)).toBeInTheDocument();
    expect(passwordInput().type).toBe("password");
  });

  it("el botón queda deshabilitado con el campo vacío", () => {
    renderDialog();
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    expect(confirmButton()).toBeEnabled();
  });

  it("el botón queda deshabilitado mientras corre la request", () => {
    deleteAccount.isPending = true;
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    const button = screen.getByRole("button", { name: "Borrando…" });
    expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
  });

  it("el botón se nombra con su texto visible, sin aria-label aparte", () => {
    renderDialog();
    expect(confirmButton()).not.toHaveAttribute("aria-label");
    expect(confirmButton()).toHaveAttribute("type", "submit");
    expect(passwordInput()).not.toHaveAttribute("aria-invalid");
    expect(passwordInput()).not.toHaveAttribute("aria-describedby");
  });

  it("Enter en el campo confirma", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(passwordInput(), "secreta-123{Enter}");

    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(deleteAccount.mutateAsync).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mutateAsync).toHaveBeenCalledWith({ password: "secreta-123" });
  });

  it("Enter con el campo vacío no confirma", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(passwordInput(), "{Enter}");

    expect(deleteAccount.mutateAsync).not.toHaveBeenCalled();
  });

  it("Enter mientras corre la request no manda otra", async () => {
    const user = userEvent.setup();
    const request = deferred();
    deleteAccount.mutateAsync = vi.fn().mockReturnValue(request.promise);
    renderDialog();
    await user.type(passwordInput(), "secreta-123{Enter}");
    await user.type(passwordInput(), "{Enter}");

    expect(deleteAccount.mutateAsync).toHaveBeenCalledTimes(1);
    request.resolve();
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  });

  it("mientras corre la request no se cierra por ninguna vía", async () => {
    const request = deferred();
    deleteAccount.mutateAsync = vi.fn().mockReturnValue(request.promise);
    const { onClose } = renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(deleteAccount.mutateAsync).toHaveBeenCalledTimes(1));

    // Escape (evento `cancel` del <dialog>), click en el backdrop, la X y «Cancelar».
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialogNode(), cancel);
    fireEvent.click(dialogNode());
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    // Cierre nativo sin `cancel` cancelable (segundo Escape sin activación): el Sheet
    // lo vuelve a abrir porque el dialog no aceptó cerrar.
    dialogNode().open = false;
    fireEvent(dialogNode(), new Event("close"));

    expect(cancel.defaultPrevented).toBe(true);
    expect(dialogNode().open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(passwordInput().value).toBe("secreta-123");

    request.resolve();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("si la request falla, el error aparece con el dialog abierto y atado al campo", async () => {
    const request = deferred();
    deleteAccount.mutateAsync = vi.fn().mockReturnValue(request.promise);
    const { onClose } = renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "otra-cosa" } });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(deleteAccount.mutateAsync).toHaveBeenCalledTimes(1));
    fireEvent(dialogNode(), new Event("cancel", { cancelable: true }));

    request.reject(new ApiError(403, { detail: "contrasena incorrecta" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("La contraseña no es correcta.");
    expect(onClose).not.toHaveBeenCalled();
    expect(dialogNode().open).toBe(true);
    expect(passwordInput()).toHaveAttribute("aria-invalid", "true");
    expect(alert.id).not.toBe("");
    expect(passwordInput().getAttribute("aria-describedby")).toContain(alert.id);
    // La mutation se resetea también tras el error: sin la contraseña en sus variables.
    expect(deleteAccount.reset).toHaveBeenCalled();

    // Ya sin request en curso, cerrar funciona y no deja el error para la próxima vez.
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("escribir de nuevo borra el error y su vínculo con el campo", async () => {
    deleteAccount.mutateAsync = vi
      .fn()
      .mockRejectedValue(new ApiError(403, { detail: "contrasena incorrecta" }));
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "otra-cosa" } });
    fireEvent.click(confirmButton());
    await screen.findByRole("alert");

    fireEvent.change(passwordInput(), { target: { value: "otra-cosa-2" } });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(passwordInput()).not.toHaveAttribute("aria-invalid");
  });

  it("con éxito borra, limpia la sesión local sin logout remoto y va a la entrada", async () => {
    const { queryClient } = renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    fireEvent.click(confirmButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(deleteAccount.mutateAsync).toHaveBeenCalledWith({ password: "secreta-123" });
    expect(clearWebSession).toHaveBeenCalledWith(queryClient, { revokeRemote: false });
  });

  it("con éxito el navegador deja de recordar que hubo una cuenta", async () => {
    markKnownAccount();
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    fireEvent.click(confirmButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(hasKnownAccount()).toBe(false);
  });

  it("con la contraseña mal avisa y no cierra la sesión", async () => {
    markKnownAccount();
    deleteAccount.mutateAsync = vi
      .fn()
      .mockRejectedValue(new ApiError(403, { detail: "contrasena incorrecta" }));
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "otra-cosa" } });
    fireEvent.click(confirmButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("La contraseña no es correcta.");
    expect(clearWebSession).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    // La cuenta sigue existiendo: el navegador la sigue recordando.
    expect(hasKnownAccount()).toBe(true);
  });

  it("ante un 429 dice cuánto esperar con el Retry-After", async () => {
    deleteAccount.mutateAsync = vi
      .fn()
      .mockRejectedValue(
        new ApiError(429, { detail: "x" }, undefined, new Headers({ "Retry-After": "3600" })),
      );
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    fireEvent.click(confirmButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Hubo varios intentos hace poco. Probá de nuevo en una hora, como mucho.",
    );
    expect(clearWebSession).not.toHaveBeenCalled();
  });

  it("al cancelar borra la contraseña y resetea la mutation", () => {
    const { onClose } = renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "secreta-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deleteAccount.reset).toHaveBeenCalled();
    expect(passwordInput().value).toBe("");
  });
});

describe("DeleteAccountDialog — cuenta de Google sin contraseña (ADR-032 D6)", () => {
  beforeEach(() => {
    me.data = { has_password: false, has_google: true };
    challenge.data = { nonce: "nonce-1" };
  });

  it("no pide contraseña: pide el desafío y le pasa el nonce al botón de Google", () => {
    renderDialog();

    expect(screen.queryByLabelText("Tu contraseña")).not.toBeInTheDocument();
    expect(challenge.enabled).toBe(true);
    expect(screen.getByRole("button", { name: "Continuar con Google" })).toHaveAttribute(
      "data-nonce",
      "nonce-1",
    );
  });

  it("la credencial de Google es la confirmación: borra y va a la entrada", async () => {
    renderDialog();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    await waitFor(() =>
      expect(deleteAccount.mutateAsync).toHaveBeenCalledWith({ google_credential: "cred-nonce-1" }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(clearWebSession).toHaveBeenCalledWith(expect.anything(), { revokeRemote: false });
  });

  it("un 403 avisa con el copy de Google, no borra la sesión y pide un desafío nuevo", async () => {
    deleteAccount.mutateAsync = vi
      .fn()
      .mockRejectedValue(new ApiError(403, { detail: "confirmacion con google invalida" }));
    renderDialog();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/No pude confirmar con Google/);
    expect(screen.queryByText("confirmacion con google invalida")).not.toBeInTheDocument();
    expect(clearWebSession).not.toHaveBeenCalled();
    expect(challenge.refetch).toHaveBeenCalled();
  });

  it("con el 403 el foco va al error (el botón queda inerte y se redibuja)", async () => {
    deleteAccount.mutateAsync = vi.fn().mockRejectedValue(new ApiError(403, { detail: "x" }));
    renderDialog();

    await userEvent.setup().click(screen.getByRole("button", { name: "Continuar con Google" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
  });

  it("mientras corre el borrado: botón inerte, «Cancelar» deshabilitado, aviso con el foco", () => {
    deleteAccount.isPending = true;
    const { onClose } = renderDialog();

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Borrando…");
    expect(status).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Continuar con Google", hidden: true }).closest("[inert]"),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    fireEvent(dialogNode(), new Event("cancel", { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("mientras se prepara el desafío no hay botón", () => {
    challenge.data = undefined;
    renderDialog();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
    expect(screen.getByText(/Preparando la confirmación con Google/)).toBeInTheDocument();
  });

  it("mientras se pide uno nuevo no se ofrece el nonce anterior", () => {
    challenge.isFetching = true;
    renderDialog();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
    expect(screen.getByText(/Preparando la confirmación con Google/)).toBeInTheDocument();
  });

  it("un nonce a punto de vencer no se ofrece", () => {
    challenge.dataUpdatedAt = Date.now() - (4 * 60_000 + 45_000);
    renderDialog();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
  });

  it("si el desafío falla, avisa y deja reintentar", async () => {
    challenge.data = undefined;
    challenge.isError = true;
    renderDialog();

    expect(screen.getByRole("alert")).toHaveTextContent(/No pude preparar la confirmación/);
    await userEvent.setup().click(screen.getByRole("button", { name: "Reintentar" }));
    expect(challenge.refetch).toHaveBeenCalled();
  });

  it("si falla el pedido de uno nuevo, no se ofrece el nonce anterior", () => {
    challenge.isError = true;
    renderDialog();
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/No pude preparar la confirmación/);
  });

  it("sin Client ID en la web avisa que no se puede confirmar con Google y no pide desafío", () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderDialog();
    expect(screen.getByRole("alert")).toHaveTextContent(/no está disponible ahora/);
    expect(screen.queryByRole("button", { name: "Continuar con Google" })).not.toBeInTheDocument();
    expect(challenge.enabled).toBe(false);
  });

  it("una cuenta con contraseña y Google confirma con la contraseña y no pide desafío", () => {
    me.data = { has_password: true, has_google: true };
    renderDialog();
    expect(screen.getByLabelText("Tu contraseña")).toBeInTheDocument();
    expect(challenge.enabled).toBe(false);
  });

  it("cerrado no pide desafío", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DeleteAccountDialog open={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(challenge.enabled).toBe(false);
  });

  it("si el perfil no carga, no adivina el método: avisa y deja reintentar", async () => {
    me.data = undefined;
    me.isError = true;
    renderDialog();

    expect(screen.queryByLabelText("Tu contraseña")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/No pude cargar tu cuenta/);
    await userEvent.setup().click(screen.getByRole("button", { name: "Reintentar" }));
    expect(me.refetch).toHaveBeenCalled();
  });
});

describe("DeleteAccountDialog — renovación del desafío", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    me.data = { has_password: false, has_google: true };
    challenge.data = { nonce: "nonce-1" };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("con la pestaña a la vista pide uno nuevo cuando el nonce pasa los 4 minutos", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    challenge.dataUpdatedAt = Date.now();
    // Como la query real: el pedido nuevo deja el nonce recién emitido.
    challenge.refetch = vi.fn(() => {
      challenge.dataUpdatedAt = Date.now();
    });
    renderDialog();

    act(() => vi.advanceTimersByTime(3 * 60_000));
    expect(challenge.refetch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(60_000 + 15_000));
    expect(challenge.refetch).toHaveBeenCalledTimes(1);
  });

  it("sin foco (el popup de Google abierto) no lo pisa", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    challenge.dataUpdatedAt = Date.now();
    renderDialog();

    act(() => vi.advanceTimersByTime(6 * 60_000));
    expect(challenge.refetch).not.toHaveBeenCalled();
  });

  it("con la pestaña oculta no lo renueva; al volver a ella, sí", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    challenge.dataUpdatedAt = Date.now();
    renderDialog();

    act(() => vi.advanceTimersByTime(6 * 60_000));
    expect(challenge.refetch).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(challenge.refetch).toHaveBeenCalledTimes(1);
  });

  it("al volver a la ventana espera un momento antes de renovar", () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    challenge.dataUpdatedAt = Date.now();
    renderDialog();
    act(() => vi.advanceTimersByTime(5 * 60_000));

    focus.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(challenge.refetch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1_000));
    expect(challenge.refetch).toHaveBeenCalledTimes(1);
  });

  it("una credencial que llega con el desafío vencido no se manda", () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    challenge.dataUpdatedAt = Date.now();
    renderDialog();
    // El popup quedó abierto más de 5 minutos (sin foco, el botón sigue a la vista).
    act(() => vi.advanceTimersByTime(5 * 60_000 + 1));
    focus.mockReturnValue(true);

    fireEvent.click(screen.getByRole("button", { name: "Continuar con Google" }));

    expect(deleteAccount.mutateAsync).not.toHaveBeenCalled();
    expect(challenge.refetch).toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/venció/);
  });

  it("después de borrar ya no pide desafío", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    challenge.dataUpdatedAt = Date.now();
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Continuar con Google" }));
    await act(async () => {});
    expect(push).toHaveBeenCalledWith("/onboarding");
    expect(challenge.enabled).toBe(false);
  });

  it("durante el borrado no lo pisa", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    challenge.dataUpdatedAt = Date.now();
    deleteAccount.mutateAsync = vi.fn(() => new Promise<void>(() => {}));
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Continuar con Google" }));
    act(() => vi.advanceTimersByTime(6 * 60_000));
    expect(challenge.refetch).not.toHaveBeenCalled();
  });
});

describe("deleteAccountErrorMessage", () => {
  it("con Google, el 403 y el 503 tienen su propio copy", () => {
    expect(deleteAccountErrorMessage(new ApiError(403, {}), "google")).toMatch(/Google/);
    expect(deleteAccountErrorMessage(new ApiError(503, {}), "google")).toMatch(/Google/);
    expect(deleteAccountErrorMessage(new ApiError(403, {}))).toBe("La contraseña no es correcta.");
  });

  it("el 503 de Mercado Pago avisa que no se borró nada, con contraseña o con Google", () => {
    const billing = new ApiError(503, {
      detail: { code: "billing_cancel_failed", message: "x" },
    });
    const text = "No pude borrar tu cuenta ahora y no se borró nada. Probá de nuevo en un rato.";
    expect(deleteAccountErrorMessage(billing)).toBe(text);
    expect(deleteAccountErrorMessage(billing, "google")).toBe(text);
  });

  it("un 503 sin código sigue con su copy de siempre", () => {
    expect(deleteAccountErrorMessage(new ApiError(503, {}))).toBe(
      "No pude borrar tu cuenta. Fijate si tenés conexión y probá de nuevo.",
    );
  });

  it("429 sin Retry-After legible no inventa un plazo", () => {
    expect(deleteAccountErrorMessage(new ApiError(429, null))).toBe(
      "Hubo varios intentos hace poco. Probá de nuevo en un rato.",
    );
  });

  it("cualquier otro error da el mensaje genérico", () => {
    expect(deleteAccountErrorMessage(new ApiError(500, null))).toBe(
      "No pude borrar tu cuenta. Fijate si tenés conexión y probá de nuevo.",
    );
    expect(deleteAccountErrorMessage(new Error("red"))).toBe(
      "No pude borrar tu cuenta. Fijate si tenés conexión y probá de nuevo.",
    );
  });
});
