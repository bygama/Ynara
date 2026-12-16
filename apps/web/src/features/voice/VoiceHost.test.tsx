import { act, render, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// La pantalla de adentro tiene sus propios tests. Con `withOrb`, deja el
// diamante de la esfera y avisa que está lista (lo que mide el viaje).
let withOrb = false;
vi.mock("./VoiceScreen", () => ({
  VoiceScreen: ({ onReady }: { onReady: () => void }) => {
    useLayoutEffect(() => {
      if (withOrb) onReady();
    }, [onReady]);
    return withOrb ? (
      <button type="button" className="y-voz-orb">
        <span className="y-diamond">
          <i className="y-diamond-core" />
        </span>
      </button>
    ) : null;
  },
}));

const { VoiceHost } = await import("./VoiceHost");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  withOrb = false;
});

describe("VoiceHost", () => {
  it("el fondo es liso: el diálogo ya no es superficie de marca", () => {
    const { container } = render(<VoiceHost open onClose={() => {}} origin={null} />);
    const dialog = container.querySelector("dialog");
    expect(dialog).toHaveClass("y-voz");
    expect(dialog).not.toHaveClass("y-brand-fill");
  });

  it("la esfera espera a que llegue el diamante (`data-voz`) y aparece al terminar el viaje", async () => {
    withOrb = true;
    const { container, findByRole } = render(<VoiceHost open onClose={() => {}} origin={null} />);
    const dialog = container.querySelector("dialog");
    await findByRole("button", { hidden: true });
    // Sin origen que medir, el diamante entra con un fundido.
    expect(dialog).toHaveAttribute("data-voz", "fade");
    const diamond = container.querySelector(".y-voz-orb .y-diamond");
    // El fin de la animación de un hijo (el núcleo que respira) no cuenta.
    act(() => {
      container
        .querySelector(".y-diamond-core")
        ?.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    expect(dialog).toHaveAttribute("data-voz", "fade");
    act(() => {
      diamond?.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    expect(dialog).not.toHaveAttribute("data-voz");
  });

  it("el diamante de origen se aparta recién cuando su copia está montada, y vuelve al cerrar", async () => {
    const origin = document.createElement("button");
    origin.innerHTML = '<span class="y-diamond"><i class="y-diamond-core"></i></span>';
    document.body.append(origin);
    const source = origin.querySelector(".y-diamond");
    try {
      // Mientras carga el contenido (sin copia), el de origen sigue a la vista.
      const loading = render(<VoiceHost open onClose={() => {}} origin={origin} />);
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(source).not.toHaveClass("y-voz-src");
      loading.unmount();

      withOrb = true;
      const shown = render(<VoiceHost open onClose={() => {}} origin={origin} />);
      await waitFor(() => expect(shown.container.querySelector(".y-voz-orb")).not.toBeNull());
      expect(source).toHaveClass("y-voz-src");
      shown.rerender(<VoiceHost open={false} onClose={() => {}} origin={origin} />);
      await waitFor(() => expect(source).not.toHaveClass("y-voz-src"));
    } finally {
      origin.remove();
    }
  });

  it("si el fin del viaje no llega (pestaña oculta), la esfera aparece igual", async () => {
    withOrb = true;
    const { container, findByRole } = render(<VoiceHost open onClose={() => {}} origin={null} />);
    const dialog = container.querySelector("dialog");
    await findByRole("button", { hidden: true });
    expect(dialog).toHaveAttribute("data-voz", "fade");
    // El tope corre con el reloj real (el contenido se carga con `lazy`).
    await act(() => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(dialog).not.toHaveAttribute("data-voz");
  });

  it("si el navegador cierra el diálogo solo, la voz se entera y se puede volver a abrir", () => {
    const onClose = vi.fn();
    const { container } = render(<VoiceHost open onClose={onClose} origin={null} />);
    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("sin diálogo");
    expect(dialog.open).toBe(true);
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("un `close` atrasado de un cierre anterior no cierra la voz recién abierta", () => {
    const onClose = vi.fn();
    const { container } = render(<VoiceHost open onClose={onClose} origin={null} />);
    const dialog = container.querySelector("dialog");
    expect(dialog?.open).toBe(true);
    dialog?.dispatchEvent(new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("el cierre que hace ella misma (ya cerrada) no vuelve a avisar", () => {
    const onClose = vi.fn();
    const { container } = render(<VoiceHost open={false} onClose={onClose} origin={null} />);
    container.querySelector("dialog")?.dispatchEvent(new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
  });
});
