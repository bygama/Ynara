import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoModeStore } from "@/features/chat/autoMode";
import { useActiveModeStore } from "@/stores/mode";
import { BREAKPOINTS } from "./breakpoints";
import { ModePicker, type ModePickerHandle } from "./ModePicker";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

function framed(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: on && query === BREAKPOINTS.framed,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  useAutoModeStore.setState({ enabled: false });
  useActiveModeStore.getState().reset();
});

describe("ModePicker", () => {
  it("dice el modo con su nombre a la vista", () => {
    render(<ModePicker value="productividad" />);
    const button = screen.getByRole("button", { name: /^Modo Productividad/ });
    expect(button).toHaveTextContent("Productividad");
  });

  it("compacto (el compositor en el celular): solo el diamante, el nombre queda accesible", () => {
    render(<ModePicker value="productividad" compact />);
    const button = screen.getByRole("button", { name: /^Modo Productividad/ });
    // Nada de «Producti…» cortado: no hay texto a la vista.
    expect(button).toHaveTextContent("");
    expect(button).toHaveClass("is-compact");
  });

  it("compacto con «Automático»: el nombre accesible dice el modo de ahora", () => {
    useAutoModeStore.setState({ enabled: true });
    render(<ModePicker value="auto" compact />);
    expect(
      screen.getByRole("button", { name: /^Modo automático, ahora .+\. Cambiar$/ }),
    ).toHaveTextContent("");
  });
});

describe("ModePicker en escritorio", () => {
  beforeEach(() => framed(true));

  it("se maneja con el teclado: entra por el elegido, flechas, Escape y vuelve al botón", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<ModePicker value="estudio" onPick={onPick} />);
    const button = screen.getByRole("button", { name: /^Modo Estudio/ });
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    await user.click(button);
    const options = screen.getAllByRole("menuitemradio");
    const at = options.findIndex((o) => o.getAttribute("aria-checked") === "true");
    expect(options[at]).toHaveTextContent("Estudio");
    expect(options[at]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(options[(at + 1) % options.length]).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(options[(at - 1 + options.length) % options.length]).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button).toHaveFocus();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("elegir avisa el modo, cierra y devuelve el foco", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<ModePicker value="estudio" onPick={onPick} />);
    const button = screen.getByRole("button", { name: /^Modo Estudio/ });
    await user.click(button);
    await user.click(screen.getByRole("menuitemradio", { name: /^Vida/ }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith("vida");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("también se abre desde afuera, y pedirlo de nuevo no lo cierra", () => {
    const ref = createRef<ModePickerHandle>();
    render(<ModePicker ref={ref} value="estudio" />);
    act(() => ref.current?.open());
    act(() => ref.current?.open());
    expect(screen.getByRole("menu", { name: "Modo" })).toBeInTheDocument();
  });
});

describe("ModePicker en angosto", () => {
  it("es una hoja, afuera del campo que la abre", async () => {
    framed(false);
    const user = userEvent.setup();
    const onPick = vi.fn();
    const { container } = render(<ModePicker value="estudio" onPick={onPick} compact />);
    await user.click(screen.getByRole("button", { name: /^Modo Estudio/ }));
    const sheet = screen.getByRole("dialog", { name: "¿Cómo te acompaño?" });
    expect(container).not.toContainElement(sheet);
    await user.click(screen.getByRole("button", { name: /^Vida/ }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith("vida");
  });
});
