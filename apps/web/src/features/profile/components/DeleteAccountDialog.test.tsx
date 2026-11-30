import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// La mutation real vive en @ynara/core; acá se aísla el comportamiento del dialog.
const deleteAccount = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
  reset: vi.fn(),
}));
vi.mock("@/features/profile/api", () => ({
  useDeleteAccount: () => deleteAccount,
}));

const clearWebSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ clearWebSession }));

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { DeleteAccountDialog, deleteAccountErrorMessage } = await import("./DeleteAccountDialog");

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
  return screen.getByRole("button", { name: "Borrar mi cuenta" });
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
      screen.getByText(/tu cuenta, tu memoria, tus conversaciones, tu agenda, tus tareas/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/descargar todos mis datos/i)).toBeInTheDocument();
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

  it("con la contraseña mal avisa y no cierra la sesión", async () => {
    deleteAccount.mutateAsync = vi
      .fn()
      .mockRejectedValue(new ApiError(403, { detail: "contrasena incorrecta" }));
    renderDialog();
    fireEvent.change(passwordInput(), { target: { value: "otra-cosa" } });
    fireEvent.click(confirmButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("La contraseña no es correcta.");
    expect(clearWebSession).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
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

describe("deleteAccountErrorMessage", () => {
  it("429 sin Retry-After legible no inventa un plazo", () => {
    expect(deleteAccountErrorMessage(new ApiError(429, null))).toBe(
      "Hubo varios intentos hace poco. Probá de nuevo en un rato.",
    );
  });

  it("cualquier otro error da el mensaje genérico", () => {
    expect(deleteAccountErrorMessage(new ApiError(500, null))).toBe(
      "No se pudo borrar tu cuenta. Intentá de nuevo.",
    );
    expect(deleteAccountErrorMessage(new Error("red"))).toBe(
      "No se pudo borrar tu cuenta. Intentá de nuevo.",
    );
  });
});
