import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import { ConfirmModal } from "./ConfirmModal";
import { DragSheet } from "./DragSheet";

// jsdom no implementa showModal/close del <dialog>.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  vi.useRealTimers();
  useA11yStore.getState().reset();
});

describe("DragSheet", () => {
  it("abierta muestra título, contenido y pie, con el título como nombre del diálogo", () => {
    render(
      <DragSheet
        open
        onClose={() => {}}
        title="Dentista"
        eyebrow="Mañana 19 hs"
        footer={<button type="button">Guardar</button>}
      >
        <p>Av. Corrientes 1234</p>
      </DragSheet>,
    );
    expect(screen.getByRole("dialog", { name: "Dentista" })).toBeInTheDocument();
    expect(screen.getByText("Mañana 19 hs")).toBeInTheDocument();
    expect(screen.getByText("Av. Corrientes 1234")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeInTheDocument();
  });

  it("cerrada no monta el contenido", () => {
    render(
      <DragSheet open={false} onClose={() => {}} title="Dentista">
        <p>Contenido</p>
      </DragSheet>,
    );
    expect(screen.queryByText("Contenido")).not.toBeInTheDocument();
  });

  it("«Cerrar», Escape y el fondo piden el cierre", async () => {
    const onClose = vi.fn();
    const { container } = render(
      <DragSheet open onClose={onClose} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    const dialog = container.querySelector("dialog") as HTMLDialogElement;
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("si el navegador la cierra solo, avisa y sigue abierta hasta que el padre la cierre", () => {
    const onClose = vi.fn();
    const { container } = render(
      <DragSheet open onClose={onClose} title="Hoja">
        <dialog data-testid="adentro" />
      </DragSheet>,
    );
    const dialog = container.querySelector("dialog") as HTMLDialogElement;
    // Un `close` atrasado, con la hoja ya abierta de nuevo, o el de un diálogo de adentro.
    fireEvent(dialog, new Event("close"));
    dialog.open = false;
    fireEvent(screen.getByTestId("adentro"), new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent(dialog, new Event("close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(true);
  });

  it("al cerrarse sale con su animación y recién después desmonta", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <DragSheet open onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    rerender(
      <DragSheet open={false} onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    const dialog = container.querySelector("dialog") as HTMLDialogElement;
    expect(dialog).toHaveClass("is-leaving");
    expect(screen.getByText("Contenido")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dialog.open).toBe(false);
    expect(screen.queryByText("Contenido")).not.toBeInTheDocument();
  });

  it("con menos movimiento cierra al instante, sin salida animada", () => {
    useA11yStore.setState({ motion: "reduce" });
    const { container, rerender } = render(
      <DragSheet open onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    rerender(
      <DragSheet open={false} onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    const dialog = container.querySelector("dialog") as HTMLDialogElement;
    expect(dialog).not.toHaveClass("is-leaving");
    expect(dialog.open).toBe(false);
  });

  it("mientras está abierta achica lo de atrás (html.y-behind) y lo suelta al cerrar", () => {
    useA11yStore.setState({ motion: "reduce" });
    const { rerender } = render(
      <DragSheet open onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    expect(document.documentElement).toHaveClass("y-behind");
    rerender(
      <DragSheet open={false} onClose={() => {}} title="Hoja">
        <p>Contenido</p>
      </DragSheet>,
    );
    expect(document.documentElement).not.toHaveClass("y-behind");
  });
});

describe("ConfirmModal", () => {
  it("es un alertdialog; confirmar corre la acción y cierra", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={onClose}
        title="¿Borrar la charla?"
        text="No se puede deshacer."
        confirm="Borrar"
        danger
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole("alertdialog", { name: "¿Borrar la charla?" });
    expect(dialog).toHaveAccessibleDescription("No se puede deshacer.");
    const confirm = screen.getByRole("button", { name: "Borrar" });
    expect(confirm).toHaveClass("y-btn-danger");
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("si el navegador lo cierra solo, avisa sin confirmar y sigue abierto", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={onClose}
        title="¿Seguro?"
        text="Texto"
        confirm="Sí"
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole("alertdialog") as HTMLDialogElement;
    // Un `close` atrasado, con el modal ya abierto de nuevo.
    fireEvent(dialog, new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
    dialog.open = false;
    fireEvent(dialog, new Event("close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
  });

  it("«Cancelar» cierra sin confirmar", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={onClose}
        title="¿Seguro?"
        text="Texto"
        confirm="Sí"
        onConfirm={onConfirm}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
