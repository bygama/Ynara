import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import { describe, expect, it, vi } from "vitest";
import { ChatComposer } from "./ChatComposer";

describe("ChatComposer", () => {
  it("Enter envía el texto trimmeado y limpia el textarea", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} busy={false} mode="productividad" />);

    const textarea = screen.getByLabelText("Escribí tu mensaje");
    await user.type(textarea, "  hola mundo  ");
    await user.keyboard("{Enter}");

    expect(onSend).toHaveBeenCalledWith("hola mundo");
    expect(textarea).toHaveValue("");
  });

  it("Shift+Enter inserta newline y NO envía", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} busy={false} mode="productividad" />);

    const textarea = screen.getByLabelText("Escribí tu mensaje");
    await user.type(textarea, "linea1");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await user.type(textarea, "linea2");

    expect(onSend).not.toHaveBeenCalled();
    expect((textarea as HTMLTextAreaElement).value).toContain("linea1");
    expect((textarea as HTMLTextAreaElement).value).toContain("linea2");
  });

  it("el botón enviar está deshabilitado si está vacío o solo espacios", async () => {
    const user = userEvent.setup();
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="productividad" />);

    const send = screen.getByLabelText("Enviar");
    expect(send).toBeDisabled();

    await user.type(screen.getByLabelText("Escribí tu mensaje"), "   ");
    expect(send).toBeDisabled();
  });

  it("no envía cuando busy", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} busy={true} mode="productividad" />);

    const textarea = screen.getByLabelText("Escribí tu mensaje");
    expect(textarea).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("no muestra contador con texto corto", () => {
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="productividad" />);
    fireEvent.change(screen.getByLabelText("Escribí tu mensaje"), { target: { value: "hola" } });
    expect(screen.queryByText(`/ ${CHAT_TEXT_MAX_LENGTH}`)).toBeNull();
  });

  it("muestra el contador y bloquea el envío cuando se pasa del límite", () => {
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="productividad" />);
    const tooLong = "a".repeat(CHAT_TEXT_MAX_LENGTH + 5);
    fireEvent.change(screen.getByLabelText("Escribí tu mensaje"), { target: { value: tooLong } });

    expect(screen.getByText(`${tooLong.length} / ${CHAT_TEXT_MAX_LENGTH}`)).toBeInTheDocument();
    expect(screen.getByLabelText("Enviar")).toBeDisabled();
  });

  describe("voz", () => {
    it("sin voz soportada no muestra el diamante", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "idle" }, supported: false, onPress: vi.fn() }}
        />,
      );
      expect(screen.queryByLabelText("Hablarle a Ynara")).toBeNull();
    });

    it("el diamante arranca la toma y no hay estado escrito en reposo", async () => {
      const user = userEvent.setup();
      const onPress = vi.fn();
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "idle" }, supported: true, onPress }}
        />,
      );
      await user.click(screen.getByLabelText("Hablarle a Ynara"));
      expect(onPress).toHaveBeenCalledOnce();
      expect(screen.queryByText(/micrófono|escucho/)).toBeNull();
    });

    it.each([
      [{ kind: "requesting" } as const, "Pidiendo permiso para el micrófono…"],
      [{ kind: "denied" } as const, /No tengo permiso para usar el micrófono/],
      [{ kind: "recording" } as const, "Te escucho. Tocá el diamante para enviar."],
      [{ kind: "transcribing" } as const, "Transcribiendo…"],
      [{ kind: "speaking" } as const, "Tocá el diamante para cortar la voz."],
      [
        { kind: "error", message: "La voz no está disponible." } as const,
        "La voz no está disponible.",
      ],
    ])("anuncia el estado %o", (state, text) => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByText(text)).toHaveAttribute("aria-live", "polite");
    });

    it("mientras transcribe el diamante no se puede tocar", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "transcribing" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Transcribiendo")).toBeDisabled();
    });

    it("mientras graba no se puede escribir ni enviar (la toma no se pierde)", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          initialText="hola"
          voice={{ state: { kind: "recording" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Escribí tu mensaje")).toBeDisabled();
      expect(screen.getByLabelText("Enviar")).toBeDisabled();
    });

    it("con el chat respondiendo solo se puede cortar la voz", () => {
      const { rerender } = render(
        <ChatComposer
          onSend={vi.fn()}
          busy
          mode="productividad"
          voice={{ state: { kind: "idle" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Hablarle a Ynara")).toBeDisabled();

      rerender(
        <ChatComposer
          onSend={vi.fn()}
          busy
          mode="productividad"
          voice={{ state: { kind: "speaking" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Cortar la voz")).toBeEnabled();
    });
  });
});
