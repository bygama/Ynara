import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { type FrameActions, FrameActionsContext } from "@/components/frame/FrameContext";
import { COMPOSER_LABEL, Composer } from "./Composer";

function renderComposer(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const actions: FrameActions = {
    openVoice: vi.fn(),
    openPalette: vi.fn(),
    openModePicker: vi.fn(),
    fillField: vi.fn(),
  };
  const onSend = vi.fn();
  render(
    <FrameActionsContext.Provider value={actions}>
      <Composer onSend={onSend} {...props} />
    </FrameActionsContext.Provider>,
  );
  return { onSend, actions, field: screen.getByRole("textbox", { name: COMPOSER_LABEL }) };
}

describe("Composer (diseño nuevo)", () => {
  it("Enter manda el texto sin espacios de más y vacía el campo", () => {
    const { onSend, field } = renderComposer();
    fireEvent.change(field, { target: { value: "  Hola Ynara  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Hola Ynara");
    expect(field).toHaveValue("");
  });

  it("Shift+Enter no manda; vacío, «Enviar» queda apagado", () => {
    const { onSend, field } = renderComposer();
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "Una línea" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Enviar" })).toBeEnabled();
  });

  it("un comienzo de frase llega con el foco al final y no se manda sin completar", () => {
    const { onSend, field } = renderComposer({ initialText: "Cumplo años el " });
    expect(field).toHaveFocus();
    expect((field as HTMLTextAreaElement).selectionStart).toBe("Cumplo años el ".length);
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "Cumplo años el 3 de mayo" } });
    expect(screen.getByRole("button", { name: "Enviar" })).toBeEnabled();
  });

  it("con una respuesta en curso, el botón detiene y Escape también", () => {
    const onStop = vi.fn();
    const { onSend, field } = renderComposer({ busy: true, onStop });
    fireEvent.change(field, { target: { value: "Otra cosa" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Detener" }));
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("el micrófono abre la voz del marco desde el botón tocado", () => {
    const { actions } = renderComposer();
    const mic = screen.getByRole("button", { name: "Hablar con Ynara" });
    fireEvent.click(mic);
    expect(actions.openVoice).toHaveBeenCalledWith(mic);
  });

  it("con una respuesta en curso, el micrófono espera", () => {
    const { actions } = renderComposer({ busy: true, onStop: vi.fn() });
    const mic = screen.getByRole("button", { name: "Hablar con Ynara" });
    expect(mic).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(mic);
    expect(actions.openVoice).not.toHaveBeenCalled();
  });

  it("↑ con el campo vacío pide editar la última pregunta", () => {
    const onEditLast = vi.fn();
    const { field } = renderComposer({ onEditLast });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(onEditLast).toHaveBeenCalledOnce();
  });

  it("la cita va arriba del campo y su ✕ la quita", () => {
    const onRemoveQuote = vi.fn();
    renderComposer({ quote: "un pasaje de la respuesta", onRemoveQuote });
    expect(screen.getByText(/un pasaje de la respuesta/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Quitar la cita" }));
    expect(onRemoveQuote).toHaveBeenCalledOnce();
  });
});
