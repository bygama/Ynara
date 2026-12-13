import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FanCards } from "./FanCards";

describe("FanCards", () => {
  const list = ["Uno", "Dos", "Tres", "Cuatro", "Cinco"].map((title) => ({
    id: title,
    title,
    onClick: vi.fn(),
  }));

  it("es una sección con título y hasta cuatro cartas", () => {
    render(<FanCards title="Pendientes" cards={list} />);
    expect(screen.getByRole("region", { name: "Pendientes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Pendientes" })).toBeInTheDocument();
    expect(document.querySelectorAll(".y-fcard")).toHaveLength(4);
    expect(screen.queryByText("Cinco")).not.toBeInTheDocument();
  });

  it("orden natural: la primera va adelante y primera para el teclado; las demás son capas", () => {
    render(<FanCards title="Atajos" cards={list.slice(0, 3)} />);
    const cardsInDom = Array.from(document.querySelectorAll<HTMLElement>(".y-fcard"));
    const first = cardsInDom[0] as HTMLElement;
    expect(first).toHaveTextContent("Uno");
    expect(first).not.toHaveClass("is-back");
    expect(first.style.getPropertyValue("--k")).toBe("0");
    expect(cardsInDom.map((c) => c.style.getPropertyValue("--k"))).toEqual(["0", "1", "2"]);
    expect(cardsInDom.filter((c) => c.classList.contains("is-back"))).toHaveLength(2);
  });

  it("el botón circular tiene nombre y corre su acción", async () => {
    const onClick = vi.fn();
    render(
      <FanCards
        title="Atajos"
        action={{ label: "Nueva conversación", onClick }}
        cards={list.slice(0, 2)}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Nueva conversación" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("tocar una carta corre la suya", async () => {
    const onClick = vi.fn();
    render(<FanCards title="Atajos" cards={[{ id: "x", title: "Agenda", onClick }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Agenda" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
