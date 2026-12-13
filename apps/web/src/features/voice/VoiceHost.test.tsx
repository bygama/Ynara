import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

// La pantalla de adentro tiene sus propios tests.
vi.mock("./VoiceScreen", () => ({ VoiceScreen: () => null }));

const { VoiceHost } = await import("./VoiceHost");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe("VoiceHost", () => {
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

  it("el cierre que hace ella misma (ya cerrada) no vuelve a avisar", () => {
    const onClose = vi.fn();
    const { container } = render(<VoiceHost open={false} onClose={onClose} origin={null} />);
    container.querySelector("dialog")?.dispatchEvent(new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
  });
});
