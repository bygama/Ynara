import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatUiMessage } from "../store";
import { QuestionBubble } from "./QuestionBubble";

function question(text: string, over: Partial<ChatUiMessage> = {}): ChatUiMessage {
  return { id: "q", role: "user", text, status: "done", ...over };
}

describe("QuestionBubble", () => {
  it("copia la pregunta, sin la cita, y lo confirma", async () => {
    const user = userEvent.setup();
    render(<QuestionBubble message={question("> el café con Carla\n\n¿a qué hora?")} />);

    expect(screen.getByText("«el café con Carla»")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copiar la pregunta" }));
    expect(await navigator.clipboard.readText()).toBe("¿a qué hora?");
    expect(screen.getByRole("button", { name: "Copiado" })).toBeInTheDocument();
  });

  it("sin onEdit no ofrece editar", () => {
    render(<QuestionBubble message={question("hola")} />);
    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
  });

  it("editar vuelve la burbuja un campo y Enter manda la pregunta nueva con su cita", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(<QuestionBubble message={question("> el pasaje\n\nantes")} onEdit={onEdit} />);

    await user.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("antes");

    await user.clear(field);
    await user.type(field, "después{Enter}");

    expect(onEdit).toHaveBeenCalledWith("> el pasaje\n\ndespués");
    expect(screen.queryByRole("textbox", { name: "Editá tu pregunta" })).toBeNull();
  });

  it("«Enviar» también manda; vacío no se puede", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(<QuestionBubble message={question("hola")} onEdit={onEdit} />);

    await user.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    await user.clear(field);
    expect(screen.getByRole("button", { name: "Enviar la pregunta editada" })).toBeDisabled();

    await user.type(field, "chau");
    await user.click(screen.getByRole("button", { name: "Enviar la pregunta editada" }));
    expect(onEdit).toHaveBeenCalledWith("chau");
  });

  it("Escape cancela sin mandar y devuelve el foco a «Editar»", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(<QuestionBubble message={question("hola")} onEdit={onEdit} />);

    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.type(screen.getByRole("textbox", { name: "Editá tu pregunta" }), " otra{Escape}");

    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText("hola")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Editar" })).toHaveFocus());
  });

  it("con un envío en curso, «Editar» espera y dice por qué, sin salir del Tab", async () => {
    const user = userEvent.setup();
    render(
      <QuestionBubble
        message={question("hola")}
        onEdit={vi.fn()}
        editBlockedReason="Esperá a que Ynara termine de responder."
      />,
    );
    const edit = screen.getByRole("button", { name: "Editar" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    expect(edit).toHaveAccessibleDescription("Esperá a que Ynara termine de responder.");

    await user.click(edit);
    expect(screen.queryByRole("textbox", { name: "Editá tu pregunta" })).toBeNull();
  });

  it("al editar, Enter del teclado en pantalla dice «enviar»", async () => {
    const user = userEvent.setup();
    render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.getByRole("textbox", { name: "Editá tu pregunta" })).toHaveAttribute(
      "enterkeyhint",
      "send",
    );
  });

  it("un toque en una acción vuelve a contar los 4 s del toque largo", () => {
    vi.useFakeTimers();
    const { container } = render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const box = container.firstElementChild as HTMLElement;
    const touch = (target: Element, type: string) =>
      act(() => {
        target.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: 0, clientY: 0 }),
        );
      });

    touch(box, "pointerdown");
    act(() => vi.advanceTimersByTime(450));
    touch(box, "pointerup");
    expect(box).toHaveAttribute("data-held", "true");

    act(() => vi.advanceTimersByTime(3000));
    touch(screen.getByRole("button", { name: "Copiar la pregunta" }), "pointerdown");
    act(() => vi.advanceTimersByTime(3000));
    expect(box).toHaveAttribute("data-held", "true");

    act(() => vi.advanceTimersByTime(1100));
    expect(box).not.toHaveAttribute("data-held");
    vi.useRealTimers();
  });

  it("mientras sostiene, el menú del sistema no sale", () => {
    const { container } = render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const box = container.firstElementChild as HTMLElement;
    act(() => {
      box.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "touch",
          clientX: 0,
          clientY: 0,
        }),
      );
    });
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    box.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it("un toque corto en la pregunta muestra sus acciones; un dedo que scrollea, no", () => {
    const { container } = render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const box = container.firstElementChild as HTMLElement;
    const touch = (type: string, x = 0, y = 0) =>
      act(() => {
        box.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: x, clientY: y }),
        );
      });

    const click = () =>
      act(() => {
        box.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

    // Scrollear: el dedo se corre más de 10 px antes de levantarse.
    touch("pointerdown");
    touch("pointermove", 0, 40);
    touch("pointerup", 0, 40);
    click();
    expect(box).not.toHaveAttribute("data-held");

    // Tocar: baja y sube en el lugar. Las acciones aparecen recién con el clic de ese
    // toque, no al levantar el dedo: así ese mismo clic no puede caer en «Editar».
    touch("pointerdown");
    touch("pointerup");
    expect(box).not.toHaveAttribute("data-held");
    click();
    expect(box).toHaveAttribute("data-held", "true");
  });

  it("un clic de mouse no las deja fijas: con mouse aparecen al pasar", () => {
    const { container } = render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const box = container.firstElementChild as HTMLElement;
    act(() => {
      for (const type of ["pointerdown", "pointerup"]) {
        box.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
      }
      box.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(box).not.toHaveAttribute("data-held");
  });

  it("en reposo, sus acciones no se dibujan pero siguen alcanzables con el Tab", async () => {
    const user = userEvent.setup();
    render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const copy = screen.getByRole("button", { name: "Copiar la pregunta" });
    const row = copy.parentElement as HTMLElement;
    expect(row).toHaveClass("opacity-0");
    await user.tab();
    expect(copy).toHaveFocus();
  });

  it("un toque largo muestra las acciones en pantallas táctiles", () => {
    vi.useFakeTimers();
    const { container } = render(<QuestionBubble message={question("hola")} onEdit={vi.fn()} />);
    const box = container.firstElementChild as HTMLElement;

    box.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerType: "touch",
        clientX: 0,
        clientY: 0,
      }),
    );
    expect(box).not.toHaveAttribute("data-held");
    vi.advanceTimersByTime(450);
    vi.useRealTimers();
    return vi.waitFor(() => expect(box).toHaveAttribute("data-held", "true"));
  });
});

describe("QuestionBubble — pregunta larga", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** jsdom no mide: el texto «ocupa» `lines` líneas de 24 px. */
  function textOf(lines: number) {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(lines * 24);
  }

  it("de más de 8 líneas se pliega a 6, con «Ver todo» y «Ver menos»", async () => {
    textOf(12);
    const user = userEvent.setup();
    render(<QuestionBubble message={question("una pregunta muy larga")} />);

    const text = screen.getByText("una pregunta muy larga");
    expect(text).toHaveClass("line-clamp-6");
    const toggle = screen.getByRole("button", { name: "Ver todo" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);
    expect(text).not.toHaveClass("line-clamp-6");
    expect(screen.getByRole("button", { name: "Ver menos" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("de 7 líneas no se pliega: no vale un botón por una línea", () => {
    textOf(7);
    render(<QuestionBubble message={question("una pregunta mediana")} />);
    expect(screen.getByText("una pregunta mediana")).not.toHaveClass("line-clamp-6");
    expect(screen.queryByRole("button", { name: "Ver todo" })).toBeNull();
  });
});
