import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

const media = vi.hoisted(() => ({ framed: false }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => media.framed }));

const { GuideSheet } = await import("./GuideSheet");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe("GuideSheet", () => {
  it("en la compu, un diálogo ancho con el texto y la miniatura lado a lado", async () => {
    media.framed = true;
    const onClose = vi.fn();
    render(<GuideSheet open onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Cómo usar Ynara" });
    expect(dialog).toHaveClass("y-guide-modal");
    expect(dialog.querySelector(".y-guide.is-dialog")).not.toBeNull();
    // El título visible es el de la pantalla, en tamaño de subtítulo.
    expect(
      within(dialog).getByRole("heading", { level: 3, name: "Hablame como quieras" }),
    ).toHaveClass("y-subtitle");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("en el celular, la hoja que sube; «Listo» al final la cierra", async () => {
    media.framed = false;
    const onClose = vi.fn();
    render(<GuideSheet open onClose={onClose} />);
    const sheet = screen.getByRole("dialog", { name: "Cómo usar Ynara" });
    expect(sheet).toHaveClass("y-sheet");
    const action = within(sheet).getByRole("button", { name: "Siguiente" });
    for (let i = 0; i < 3; i += 1) await userEvent.click(action);
    await userEvent.click(within(sheet).getByRole("button", { name: "Listo" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
