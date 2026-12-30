import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { DragSheet } from "./DragSheet";
import { ActionMenu, Menu, type MenuEntry } from "./Menu";
import { TimePicker } from "./TimePicker";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const picked = vi.fn();
const ITEMS: MenuEntry[] = [
  { label: "Editar", icon: "editar", shortcut: "E", onSelect: () => picked("editar") },
  { label: "Mover", disabled: true, onSelect: () => picked("mover") },
  { label: "Posponer", hint: "Para mañana", onSelect: () => picked("posponer") },
  "separator",
  { label: "Borrar", danger: true, onSelect: () => picked("borrar") },
];

function narrow(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: on && query === "(max-width: 40rem)",
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  picked.mockClear();
  narrow(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  narrow(false);
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
  Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
});

const Demo = ({ items = ITEMS }: { items?: MenuEntry[] }) => (
  <Menu
    label="Acciones"
    items={items}
    trigger={(props) => (
      <Button {...props} aria-label="Más opciones">
        …
      </Button>
    )}
  />
);

describe("Menu", () => {
  it("se maneja entero con el teclado: flechas, Inicio, Fin y la letra", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    const trigger = screen.getByRole("button", { name: "Más opciones" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menu", { name: "Acciones" })).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const item = (name: RegExp) => screen.getByRole("menuitem", { name });
    expect(item(/Editar/)).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(item(/Posponer/)).toHaveFocus();
    await user.keyboard("{End}{ArrowDown}");
    expect(item(/Editar/)).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(item(/Borrar/)).toHaveFocus();
    await user.keyboard("{Home}p");
    expect(item(/Posponer/)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(picked.mock.calls).toEqual([["posponer"]]);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("una apagada se alcanza y dice por qué, pero no hace nada", async () => {
    const user = userEvent.setup();
    const hint = "Ya es la primera.";
    render(
      <Demo
        items={[
          { label: "Editar", onSelect: () => picked("editar") },
          { label: "Subir", disabled: true, hint, onSelect: () => picked("subir") },
        ]}
      />,
    );
    await user.tab();
    await user.keyboard("{Enter}{ArrowDown}");
    const off = screen.getByRole("menuitem", { name: `Subir ${hint}` });
    expect(off).toHaveFocus();
    expect(off).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Enter}");
    await user.click(off);
    expect(picked).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Home}s");
    expect(off).toHaveFocus();
  });

  it("flecha arriba entra por el final; el Tab y tocar afuera lo cierran", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Demo />
        <input aria-label="Después" />
      </>,
    );
    await user.tab();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Borrar" })).toHaveFocus();
    await user.tab();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.click(screen.getByRole("button"));
    await user.click(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // El propio botón también lo cierra, sin volver a abrirlo.
    await user.click(screen.getByRole("button"));
    await user.click(screen.getByRole("button"));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("con opciones excluyentes entra por la elegida", async () => {
    const user = userEvent.setup();
    render(
      <Demo
        items={[
          { label: "Estudio", checked: false, onSelect: () => {} },
          { label: "Vida", checked: true, onSelect: () => {} },
        ]}
      />,
    );
    await user.click(screen.getByRole("button"));
    expect(screen.getByRole("menuitemradio", { name: "Vida", checked: true })).toHaveFocus();
  });

  it.each([
    ["con la API Popover", true],
    ["sin la API Popover", false],
  ])("adentro de una hoja, %s: Escape cierra el menú y no la hoja", async (_, native) => {
    const shown: HTMLElement[] = [];
    if (native) {
      HTMLElement.prototype.showPopover = function showPopover(this: HTMLElement) {
        shown.push(this);
      };
      HTMLElement.prototype.hidePopover = function hidePopover(this: HTMLElement) {
        shown.splice(shown.indexOf(this), 1);
      };
    }
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <DragSheet open onClose={onClose} title="Hoja">
        <Demo />
      </DragSheet>,
    );
    const trigger = screen.getByRole("button", { name: "Más opciones" });
    await user.click(trigger);
    // jsdom esconde todo `[popover]`: no conoce `:popover-open`.
    const menu = screen.getByRole("menu", { hidden: true });
    // Afuera del <dialog> modal no recibiría clics ni foco.
    expect(screen.getByRole("dialog", { name: "Hoja" })).toContainElement(menu);
    expect(shown).toHaveLength(native ? 1 : 0);
    expect(menu.closest(".y-float")?.getAttribute("popover")).toBe(native ? "manual" : null);
    // El navegador cierra el diálogo solo si nadie cancela la tecla.
    const passed = fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(passed).toBe(false);
    expect(screen.queryByRole("menu", { hidden: true })).not.toBeInTheDocument();
    expect(shown).toHaveLength(0);
    expect(trigger).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    // Con el menú cerrado, la tecla vuelve a ser de la hoja.
    expect(fireEvent.keyDown(trigger, { key: "Escape" })).toBe(true);
  });

  it("en el celular es otra hoja: se cierra y se arrastra sola", async () => {
    narrow(true);
    const onClose = vi.fn();
    const { container } = render(
      <DragSheet open onClose={onClose} title="Hoja">
        <Demo />
      </DragSheet>,
    );
    const outer = container.querySelector(".y-sheet-in") as HTMLElement;
    const trigger = screen.getByRole("button", { name: "Más opciones" });
    // El <dialog> devuelve el foco a quien lo tenía al abrirse: tiene que ser el botón,
    // aunque el navegador no lo haya enfocado al tocarlo.
    let before: Element | null = null;
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      before = document.activeElement;
      this.open = true;
    });
    fireEvent.click(trigger);
    expect(before).toBe(trigger);
    const inner = screen.getByRole("dialog", { name: "Acciones" });
    expect(screen.getByRole("menuitem", { name: /Editar/ })).toHaveFocus();
    const head = inner.querySelector(".y-sheet-head") as HTMLElement;
    fireEvent.pointerDown(head, { pointerId: 1, button: 0, clientY: 0 });
    fireEvent.pointerMove(head, { pointerId: 1, clientY: 60 });
    expect(outer.style.translate).toBe("");
    expect((inner.querySelector(".y-sheet-in") as HTMLElement).style.translate).toBe("0 60.0px");
    fireEvent.pointerCancel(head, { pointerId: 1, clientY: 60 });
    fireEvent(inner, new Event("cancel", { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(inner).not.toHaveAttribute("open"));
  });

  it("con un modal abierto encima, Escape es del modal", async () => {
    const user = userEvent.setup();
    function Both() {
      const [modal, setModal] = useState(false);
      return (
        <>
          <Demo />
          <button type="button" onClick={() => setModal(true)}>
            Modal
          </button>
          <DragSheet open={modal} onClose={() => {}} title="Encima">
            <p>…</p>
          </DragSheet>
        </>
      );
    }
    render(<Both />);
    await user.click(screen.getByRole("button", { name: "Más opciones" }));
    fireEvent.click(screen.getByRole("button", { name: "Modal" }));
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("se da vuelta cuando abajo no entra y no se sale por los costados", async () => {
    const user = userEvent.setup();
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(375);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("y-float")
        ? rect(Number.parseFloat(this.style.left), Number.parseFloat(this.style.top), 300, 200)
        : rect(330, window.innerHeight - 60, 40, 40);
    });
    render(<Demo />);
    await user.click(screen.getByRole("button"));
    const float = screen.getByRole("menu").closest(".y-float") as HTMLElement;
    expect(float.dataset.side).toBe("top");
    expect(float.style.left).toBe(`${375 - 8 - 300}px`);
    expect(float.style.top).toBe(`${window.innerHeight - 60 - 8 - 200}px`);
  });
});

describe("lista más larga que su tope", () => {
  it("hacia arriba queda pegada al campo", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(252);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(252);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(3400);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.classList.contains("y-float")
        ? Number.parseFloat(this.style.top)
        : window.innerHeight - 60;
      const left = Number.parseFloat(this.style.left) || 0;
      return { left, top, right: left + 200, bottom: top + 44, width: 200 } as DOMRect;
    });
    render(<TimePicker label="Hora" value={null} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("combobox"));
    const float = screen.getByRole("listbox").closest(".y-float") as HTMLElement;
    expect(float.dataset.side).toBe("top");
    expect(float.style.top).toBe(`${window.innerHeight - 60 - 8 - 252}px`);
    expect(float.style.getPropertyValue("--float-max")).toBe("252px");
  });
});

describe("ActionMenu", () => {
  const Card = () => (
    <ActionMenu label="Acciones de Dentista" items={ITEMS}>
      <a href="#dentista">Dentista</a>
    </ActionMenu>
  );

  it("el clic derecho lo abre y al cerrar el foco vuelve a lo que envuelve", async () => {
    const user = userEvent.setup();
    render(<Card />);
    const link = screen.getByRole("link");
    expect(fireEvent.contextMenu(link, { button: 2, clientX: 40, clientY: 50 })).toBe(false);
    expect(screen.getByRole("menu", { name: "Acciones de Dentista" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(link).toHaveFocus();
  });

  // En desarrollo y en los e2e, React monta dos veces: el foco que vuelve solo no lo cierra.
  it("en modo estricto también queda abierto", () => {
    render(<Card />, { wrapper: StrictMode });
    const link = screen.getByRole("link");
    act(() => link.focus());
    fireEvent.contextMenu(link, { button: 2, clientX: 40, clientY: 50 });
    expect(screen.getByRole("menu", { name: "Acciones de Dentista" })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem")[0]).toHaveFocus();
  });

  it("con Mayús queda el del navegador; con la tecla de menú abre el nuestro", () => {
    render(<Card />);
    const link = screen.getByRole("link");
    expect(fireEvent.contextMenu(link, { button: 2, shiftKey: true })).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.contextMenu(link, { button: 0, shiftKey: true });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("apretar largo lo abre sin tocar además la fila; correr el dedo lo cancela", () => {
    vi.useFakeTimers();
    render(<Card />);
    const link = screen.getByRole("link");
    const down = { pointerType: "touch", isPrimary: true, clientX: 10, clientY: 10 };
    fireEvent.pointerDown(link, down);
    fireEvent.pointerMove(link, { ...down, clientY: 40 });
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(fireEvent.touchEnd(link)).toBe(true);

    fireEvent.pointerDown(link, down);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(fireEvent.touchEnd(link)).toBe(false);
  });

  it("un toque corto no lo abre", () => {
    vi.useFakeTimers();
    render(<Card />);
    const link = screen.getByRole("link");
    fireEvent.pointerDown(link, { pointerType: "touch", isPrimary: true });
    fireEvent.pointerUp(link, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
