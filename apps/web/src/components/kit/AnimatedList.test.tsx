import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import { AnimatedList, AnimatedNumber } from "./AnimatedList";

const animate = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  animate.mockClear();
  Element.prototype.animate = function (this: Element, frames: unknown) {
    animate(this.textContent, frames);
  } as unknown as Element["animate"];
  // Cada fila mide 40: su lugar es su orden.
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return [...(this.parentElement?.children ?? [])].indexOf(this) * 40;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "animate");
  useA11yStore.getState().reset();
});

const List = ({ items }: { items: string[] }) => (
  <AnimatedList label="Pendientes" items={items} itemKey={(i) => i}>
    {(i) => <button type="button">{i}</button>}
  </AnimatedList>
);
const rows = () => screen.queryAllByRole("listitem", { hidden: true }).map((li) => li.textContent);
const moved = () =>
  animate.mock.calls.filter(([, f]) => /translateY\(-?\d+px\)/.test(f[0]?.transform ?? ""));

describe("AnimatedList", () => {
  it("al abrir no anima; lo nuevo aparece y el resto se corre desde donde estaba", () => {
    const { rerender } = render(<List items={["a", "b"]} />);
    expect(animate).not.toHaveBeenCalled();
    // Otro arreglo con lo mismo adentro no es un cambio.
    rerender(<List items={["a", "b"]} />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<List items={["n", "a", "b"]} />);
    expect(animate).toHaveBeenCalledWith("n", [{ opacity: 0 }, { opacity: 1 }]);
    expect(animate).toHaveBeenCalledWith("a", [
      { transform: "translateY(-40px)" },
      { transform: "translateY(0)" },
    ]);
  });

  it("lo que se saca se desvanece en su lugar, sin foco ni lector, y después se va", () => {
    const { rerender } = render(<List items={["a", "b", "c"]} />);
    rerender(<List items={["a", "c"]} />);
    expect(rows()).toEqual(["a", "b", "c"]);
    const leaving = screen.getByText("b").closest("li");
    expect(leaving).toHaveAttribute("inert");
    expect(moved()).toHaveLength(0);
    act(() => vi.advanceTimersByTime(300));
    expect(rows()).toEqual(["a", "c"]);
    expect(moved().map(([text]) => text)).toEqual(["c"]);
  });

  it("deshacer a tiempo lo deja como estaba", () => {
    const { rerender } = render(<List items={["a", "b"]} />);
    rerender(<List items={["b"]} />);
    rerender(<List items={["a", "b"]} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(rows()).toEqual(["a", "b"]);
    expect(screen.getByText("a").closest("li")).not.toHaveAttribute("inert");
  });

  it.each([
    "normal",
    "reduce",
  ] as const)("movimiento %s: el foco pasa a la fila que quedó en su lugar", (motion) => {
    useA11yStore.setState({ motion });
    const { rerender } = render(<List items={["a", "b", "c"]} />);
    act(() => screen.getByRole("button", { name: "b" }).focus());
    rerender(<List items={["a", "c"]} />);
    expect(screen.getByRole("button", { name: "c" })).toHaveFocus();
    rerender(<List items={["a"]} />);
    expect(screen.getByRole("button", { name: "a" })).toHaveFocus();
  });

  it("sin el foco adentro, no lo roba", () => {
    const { rerender } = render(<List items={["a", "b"]} />);
    rerender(<List items={["b"]} />);
    expect(document.body).toHaveFocus();
  });

  it("con menos movimiento cambia de una y no anima", () => {
    useA11yStore.setState({ motion: "reduce" });
    const { rerender } = render(<List items={["a", "b"]} />);
    rerender(<List items={["n", "b"]} />);
    expect(rows()).toEqual(["n", "b"]);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("AnimatedNumber", () => {
  it("se mueve solo al cambiar, hacia donde cambia, y no habla salvo que se pida", () => {
    const { rerender } = render(<AnimatedNumber value={4} format={(n) => `${n} de 30`} />);
    expect(animate).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    rerender(<AnimatedNumber value={5} format={(n) => `${n} de 30`} announce />);
    expect(animate).toHaveBeenCalledWith("5 de 30", [{ translate: "0 40%" }, { translate: "0 0" }]);
    expect(screen.getByRole("status")).toHaveTextContent("5 de 30");
    animate.mockClear();
    act(() => useA11yStore.setState({ motion: "reduce" }));
    rerender(<AnimatedNumber value={6} />);
    expect(animate).not.toHaveBeenCalled();
  });
});
