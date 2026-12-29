import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Los dos borrados con el aspecto del diseño nuevo: la seguridad es la misma de siempre
// (`DeleteAccountDialog.test.tsx`, `WipeMemoryDialog.test.tsx`).
vi.mock("@/lib/features", () => ({ FEATURES: { newDesign: true } }));

const remove = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }));
vi.mock("@/features/profile/api", () => ({
  DELETE_CHALLENGE_REFRESH_MS: 4 * 60_000,
  DELETE_CHALLENGE_TTL_MS: 5 * 60_000,
  useDeleteAccount: () => remove,
  useMe: () => ({ data: { has_password: true, has_google: false }, isError: false }),
  useDeleteChallenge: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
}));
const preview = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false, isError: false }));
const wipe = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false, error: null }));
vi.mock("@/features/memory/api", () => ({
  useMemoryWipePreview: () => ({ ...preview, reset: vi.fn() }),
  useMemoryWipeExecute: () => ({ ...wipe, reset: vi.fn() }),
}));
vi.mock("@/lib/session", () => ({ clearWebSession: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { DeleteAccountDialog } = await import("./DeleteAccountDialog");
const { WipeMemoryDialog } = await import("./WipeMemoryDialog");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  push.mockReset();
  remove.mutateAsync = vi.fn().mockResolvedValue(undefined);
  preview.mutateAsync = vi
    .fn()
    .mockResolvedValue({ semantic: 1, episodic: 0, procedural: 0, total: 1 });
  preview.isError = false;
  wipe.mutateAsync = vi.fn().mockResolvedValue({ deleted: 1 });
});

function pendingForever() {
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<never>((_, r) => {
    reject = r;
  });
  return { promise, reject: (error: unknown) => reject(error) };
}

/** Escape, el fondo, la cruz, «Cancelar» y el cierre del navegador sin `cancel`. */
function tryEveryExit(dialog: HTMLDialogElement) {
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(dialog);
  fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  dialog.open = false;
  fireEvent(dialog, new Event("close"));
}

describe("borrar tu cuenta", () => {
  function renderDialog() {
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DeleteAccountDialog open onClose={onClose} />
      </QueryClientProvider>,
    );
    return { onClose };
  }
  const password = () => screen.getByLabelText("Tu contraseña", { selector: "input" });

  it("pide la contraseña y dice siempre «tu cuenta»", async () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "Borrar tu cuenta" });
    expect(dialog).not.toHaveTextContent(/mi cuenta/);
    expect(password()).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByRole("button", { name: "Borrar tu cuenta" })).toBeDisabled();
    await userEvent.click(password());
    await userEvent.paste("secreta-123");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    expect(remove.mutateAsync).toHaveBeenCalledWith({ password: "secreta-123" });
  });

  it("con el borrado en curso no se cierra por ninguna vía; el error cae en el campo", async () => {
    const request = pendingForever();
    remove.mutateAsync = vi.fn().mockReturnValue(request.promise);
    const { onClose } = renderDialog();
    await userEvent.click(password());
    await userEvent.paste("otra-cosa");
    await userEvent.keyboard("{Enter}");

    const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Borrar tu cuenta" });
    tryEveryExit(dialog);
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    request.reject(new ApiError(403, {}));
    expect(await screen.findByRole("alert")).toHaveTextContent("La contraseña no es correcta.");
    expect(password()).toHaveAttribute("aria-invalid", "true");
    expect(password()).toHaveFocus();
  });
});

describe("borrar tu memoria", () => {
  const word = () => screen.getByRole("textbox", { name: /para confirmar/ });
  const confirm = () => screen.getByRole("button", { name: /confirmar borrado permanente/i });

  it("cuenta en singular y exige la palabra exacta", async () => {
    const onSuccess = vi.fn();
    render(<WipeMemoryDialog open onClose={vi.fn()} onSuccess={onSuccess} />);
    expect(await screen.findByText("1 recuerdo")).toBeInTheDocument();
    expect(screen.getByText("1 hecho")).toBeInTheDocument();
    fireEvent.change(word(), { target: { value: "borrar" } });
    expect(confirm()).toBeDisabled();
    fireEvent.change(word(), { target: { value: "BORRAR" } });
    fireEvent.click(confirm());
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(wipe.mutateAsync).toHaveBeenCalledWith({
      expected_semantic: 1,
      expected_episodic: 0,
      expected_procedural: 0,
    });
  });

  it("con el borrado en curso no se cierra ni manda otro", async () => {
    wipe.mutateAsync = vi.fn().mockReturnValue(pendingForever().promise);
    const onClose = vi.fn();
    render(<WipeMemoryDialog open onClose={onClose} />);
    await screen.findByText("1 recuerdo");
    fireEvent.change(word(), { target: { value: "BORRAR" } });
    fireEvent.click(confirm());
    fireEvent.click(confirm());
    const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Borrar tu memoria" });
    tryEveryExit(dialog);
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(wipe.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("si no puede contar, lo dice y deja reintentar", async () => {
    preview.mutateAsync = vi.fn().mockRejectedValue(new Error("red"));
    preview.isError = true;
    render(<WipeMemoryDialog open onClose={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/No pude contar/);
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(preview.mutateAsync).toHaveBeenCalledTimes(2);
    expect(confirm()).toBeDisabled();
  });
});
