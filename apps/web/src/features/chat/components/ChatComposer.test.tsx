import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDraft, saveDraft } from "../drafts";
import { AI_NOTICE, ChatComposer, OFFLINE_NOTICE } from "./ChatComposer";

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

  it("con el chat respondiendo se puede seguir escribiendo, pero no enviar", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} busy={true} mode="productividad" />);

    const textarea = screen.getByLabelText("Escribí tu mensaje");
    // Habilitado: el foco no se cae al <body> al enviar y el campo no se apaga.
    expect(textarea).toBeEnabled();
    await user.type(textarea, "lo próximo");
    await user.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("lo próximo");
    expect(textarea).toHaveFocus();
  });

  it("Escape detiene la respuesta en curso", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy onStop={onStop} mode="productividad" />);

    await user.click(screen.getByLabelText("Escribí tu mensaje"));
    await user.keyboard("{Escape}");
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("Escape sin una respuesta en curso no hace nada", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy={false} onStop={onStop} mode="productividad" />);

    await user.click(screen.getByLabelText("Escribí tu mensaje"));
    await user.keyboard("{Escape}");
    expect(onStop).not.toHaveBeenCalled();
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
      [{ kind: "denied" } as const, "Habilitá el micrófono en el navegador."],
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
      const onPress = vi.fn();
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "transcribing" }, supported: true, onPress }}
        />,
      );
      const diamond = screen.getByLabelText("Transcribiendo");
      // aria-disabled, no disabled: el foco no se cae al <body> en cada turno.
      expect(diamond).toHaveAttribute("aria-disabled", "true");
      expect(diamond).toBeEnabled();
      fireEvent.click(diamond);
      expect(onPress).not.toHaveBeenCalled();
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
      const field = screen.getByLabelText("Escribí tu mensaje");
      // Solo lectura y no `disabled`: el foco se queda en el campo.
      expect(field).toHaveAttribute("readonly");
      expect(field).toHaveAttribute("aria-disabled", "true");
      expect(field).toBeEnabled();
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
      expect(screen.getByLabelText("Hablarle a Ynara")).toHaveAttribute("aria-disabled", "true");

      rerender(
        <ChatComposer
          onSend={vi.fn()}
          busy
          mode="productividad"
          voice={{ state: { kind: "speaking" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Cortar la voz")).not.toHaveAttribute("aria-disabled");
    });

    it("mientras pide permiso se puede escribir y el diamante cancela", () => {
      const onPress = vi.fn();
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          initialText="hola"
          voice={{ state: { kind: "requesting" }, supported: true, onPress }}
        />,
      );
      expect(screen.getByLabelText("Escribí tu mensaje")).toBeEnabled();
      expect(screen.getByLabelText("Enviar")).toBeEnabled();
      const diamond = screen.getByLabelText("Cancelar el pedido de micrófono");
      // Se puede tocar, así que no se ve apagado.
      expect(diamond.firstElementChild).toHaveStyle({ opacity: "1" });
      fireEvent.click(diamond);
      expect(onPress).toHaveBeenCalledOnce();
    });

    it("el diamante no usa aria-pressed (su nombre ya cambia con el estado)", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "recording" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByLabelText("Terminar y enviar")).not.toHaveAttribute("aria-pressed");
    });

    it("en reposo la línea de estado no ocupa lugar", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="productividad"
          voice={{ state: { kind: "idle" }, supported: true, onPress: vi.fn() }}
        />,
      );
      const status = document.querySelector('[aria-live="polite"]');
      expect(status).toHaveClass("sr-only");
    });
  });

  describe("una sola caja", () => {
    it("el placeholder sigue al modo", () => {
      const { rerender } = render(<ChatComposer onSend={vi.fn()} busy={false} mode="bienestar" />);
      expect(screen.getByRole("textbox", { name: "Escribí tu mensaje" })).toHaveAttribute(
        "placeholder",
        "Contame cómo venís…",
      );
      rerender(<ChatComposer onSend={vi.fn()} busy={false} mode="productividad" />);
      expect(screen.getByRole("textbox", { name: "Escribí tu mensaje" })).toHaveAttribute(
        "placeholder",
        "¿Qué hay que resolver?",
      );
    });

    it("enviar se despierta con texto y vuelve a dormirse al vaciar", async () => {
      const user = userEvent.setup();
      render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" />);
      const field = screen.getByRole("textbox", { name: "Escribí tu mensaje" });
      const send = screen.getByRole("button", { name: "Enviar" });
      expect(send).toBeDisabled();
      await user.type(field, "hola");
      expect(send).toBeEnabled();
      await user.clear(field);
      expect(send).toBeDisabled();
    });

    it("en el chat vacío, debajo dice que responde una IA", () => {
      render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" showNotice />);
      expect(screen.getByText(AI_NOTICE)).toBeInTheDocument();
    });

    it("con la conversación andando, el aviso no se repite bajo cada turno", () => {
      render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" />);
      expect(screen.queryByText(AI_NOTICE)).toBeNull();
    });

    it("el estado de la voz es de un renglón: no empuja la caja", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="vida"
          voice={{
            state: {
              kind: "error",
              message: "Fueron muchos pedidos de voz seguidos. Esperá un momento.",
            },
            supported: true,
            onPress: vi.fn(),
          }}
        />,
      );
      const status = screen.getByText(/Fueron muchos pedidos/);
      expect(status).toHaveClass("truncate");
      // A la vista se corta; el texto entero queda en el `title` y en la región viva.
      expect(status).toHaveAttribute("title", status.textContent);
    });

    it("mientras hay voz, esa misma línea dice su estado en vez del aviso", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="vida"
          showNotice
          voice={{ state: { kind: "recording" }, supported: true, onPress: vi.fn() }}
        />,
      );
      expect(screen.getByText("Te escucho. Tocá el diamante para enviar.")).toBeInTheDocument();
      expect(screen.queryByText(AI_NOTICE)).toBeNull();
    });

    it("con el chat respondiendo, el botón redondo detiene", async () => {
      const user = userEvent.setup();
      const onStop = vi.fn();
      render(<ChatComposer onSend={vi.fn()} busy onStop={onStop} mode="vida" />);
      expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Detener" }));
      expect(onStop).toHaveBeenCalledOnce();
    });

    it("Enter durante una composición (IME) no envía", () => {
      const onSend = vi.fn();
      render(<ChatComposer onSend={onSend} busy={false} mode="vida" initialText="hola" />);
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Escribí tu mensaje" }), {
        key: "Enter",
        isComposing: true,
      });
      expect(onSend).not.toHaveBeenCalled();
    });

    it("el selector de modo va primero en la fila de herramientas de la caja", () => {
      render(
        <ChatComposer
          onSend={vi.fn()}
          busy={false}
          mode="vida"
          modeControl={<button type="button">Modo Vida. Cambiar de modo</button>}
        />,
      );
      const picker = screen.getByRole("button", { name: "Modo Vida. Cambiar de modo" });
      const row = picker.parentElement as HTMLElement;
      expect(row.firstElementChild).toBe(picker);
    });

    it("la caja no lleva ajustes: «Ver razonamiento» vive en Tú", () => {
      render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" />);
      expect(screen.queryByRole("switch", { name: "Ver razonamiento" })).toBeNull();
    });
  });
});

describe("ChatComposer — cita", () => {
  it("muestra la cita como chip y «Quitar la cita» la saca y devuelve el foco al campo", async () => {
    const user = userEvent.setup();
    const onRemoveQuote = vi.fn();
    render(
      <ChatComposer
        onSend={vi.fn()}
        busy={false}
        mode="vida"
        quote="el café con Carla"
        onRemoveQuote={onRemoveQuote}
      />,
    );

    expect(screen.getByText("«el café con Carla»")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Quitar la cita" }));
    expect(onRemoveQuote).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveFocus();
  });

  it("la cita cuenta para el límite", () => {
    const quote = "c".repeat(100);
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" quote={quote} />);

    const textarea = screen.getByLabelText("Escribí tu mensaje");
    // Entra solo, pero con la cita adelante se pasa.
    fireEvent.change(textarea, { target: { value: "x".repeat(CHAT_TEXT_MAX_LENGTH - 50) } });

    expect(screen.getByLabelText("Enviar")).toBeDisabled();
    expect(
      screen.getByText(`${CHAT_TEXT_MAX_LENGTH + 54} / ${CHAT_TEXT_MAX_LENGTH}`),
    ).toBeInTheDocument();
  });
});

describe("ChatComposer — borrador por conversación", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("lo escrito y no mandado vuelve al volver a la conversación", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />,
    );
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "una idea a medias");
    // Cambiar de conversación desmonta el campo: lo pendiente se guarda ya.
    unmount();

    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="b" />);
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("");
    expect(readDraft("a")).toBe("una idea a medias");
  });

  it("al montar trae el borrador de su conversación", () => {
    saveDraft("a", "lo que quedó");
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />);
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("lo que quedó");
  });

  it("al recargar, el borrador está en el campo", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />,
    );
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "para después");
    window.dispatchEvent(new Event("pagehide"));
    unmount();

    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />);
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("para después");
  });

  it("mandar borra el borrador", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />,
    );
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "listo{Enter}");
    unmount();
    expect(readDraft("a")).toBe("");
  });

  it("vaciar el campo borra el borrador", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatComposer onSend={vi.fn()} busy={false} mode="vida" draftKey="a" />,
    );
    const field = screen.getByLabelText("Escribí tu mensaje");
    await user.type(field, "no");
    await user.clear(field);
    unmount();
    expect(readDraft("a")).toBe("");
  });

  it("el prefill de Hoy gana sobre el borrador", () => {
    render(
      <ChatComposer
        onSend={vi.fn()}
        busy={false}
        mode="vida"
        draftKey="a"
        initialText="Prepará la reunión"
      />,
    );
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("Prepará la reunión");
  });
});

describe("ChatComposer — ↑ edita la última pregunta", () => {
  it("con el campo vacío, ↑ pide editar la última pregunta", async () => {
    const user = userEvent.setup();
    const onEditLast = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" onEditLast={onEditLast} />);
    await user.click(screen.getByLabelText("Escribí tu mensaje"));
    await user.keyboard("{ArrowUp}");
    expect(onEditLast).toHaveBeenCalledTimes(1);
  });

  it("con texto, ↑ mueve el cursor y no edita nada", async () => {
    const user = userEvent.setup();
    const onEditLast = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" onEditLast={onEditLast} />);
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "hola");
    await user.keyboard("{ArrowUp}");
    expect(onEditLast).not.toHaveBeenCalled();
  });
});

describe("ChatComposer — detener", () => {
  it("detener devuelve el foco al campo", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy mode="vida" onStop={onStop} />);
    await user.click(screen.getByRole("button", { name: "Detener" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveFocus();
  });

  it("el segundo clic de un doble clic no detiene la respuesta recién pedida", () => {
    const onStop = vi.fn();
    render(<ChatComposer onSend={vi.fn()} busy mode="vida" onStop={onStop} />);
    fireEvent.click(screen.getByRole("button", { name: "Detener" }), { detail: 2 });
    expect(onStop).not.toHaveBeenCalled();
  });
});

describe("ChatComposer — aviso breve", () => {
  it("un aviso se ve en la línea de abajo aunque la voz tenga un estado", () => {
    render(
      <ChatComposer
        onSend={vi.fn()}
        busy={false}
        mode="vida"
        notice="Respuesta copiada."
        voice={{
          state: { kind: "error", message: "Sin micrófono." },
          supported: true,
          onPress: vi.fn(),
        }}
      />,
    );
    expect(screen.getByText("Respuesta copiada.")).toBeVisible();
  });
});

describe("ChatComposer — sin conexión", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function goOffline(probe: () => Promise<unknown>) {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn(probe));
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
  }

  it("sin red de verdad, enviar se apaga, dice por qué y lo escrito queda", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} busy={false} mode="vida" draftKey="s1" />);
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "hola");

    goOffline(() => Promise.reject(new TypeError("Failed to fetch")));

    const send = screen.getByRole("button", { name: "Enviar" });
    await waitFor(() => expect(send).toBeDisabled());
    expect(screen.getByText(OFFLINE_NOTICE)).toBeInTheDocument();
    expect(send).toHaveAccessibleDescription(OFFLINE_NOTICE);
    await user.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("hola");

    // Vuelve la red: se puede mandar.
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(send).toBeEnabled();
    expect(screen.queryByText(OFFLINE_NOTICE)).toBeNull();
  });

  it("si el navegador dice que no hay red pero el backend contesta, se puede mandar", async () => {
    const user = userEvent.setup();
    render(<ChatComposer onSend={vi.fn()} busy={false} mode="vida" />);
    await user.type(screen.getByLabelText("Escribí tu mensaje"), "hola");

    const probe = vi.fn(async () => new Response(null, { status: 200 }));
    goOffline(probe);

    await waitFor(() => expect(probe).toHaveBeenCalled());
    expect(probe).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/health$/),
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.getByRole("button", { name: "Enviar" })).toBeEnabled();
    expect(screen.queryByText(OFFLINE_NOTICE)).toBeNull();
  });
});
