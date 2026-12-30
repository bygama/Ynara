import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { type StackCard, StackCards } from "./StackCards";

const cards = (onClick = vi.fn()): StackCard[] => [
  { id: "a", meta: "En 20 min", title: "Dentista", sub: "Av. Corrientes 1234", onClick },
  { id: "b", meta: "19 hs", title: "Yoga", onClick },
  { id: "c", title: "Cena con Juli", onClick },
  { id: "d", title: "Sobra" },
];

describe("StackCards", () => {
  it("muestra hasta tres cartas en un grupo con nombre", () => {
    render(<StackCards memoryKey="t1" label="Lo próximo" cards={cards()} />);
    const group = screen.getByRole("group", { name: "Lo próximo" });
    expect(group.querySelectorAll(".y-scard")).toHaveLength(3);
    expect(screen.queryByText("Sobra")).not.toBeInTheDocument();
  });

  it("ninguna carta lleva ondas: el texto ocupa la carta entera", () => {
    render(<StackCards memoryKey="t0" label="Pila" cards={cards()} />);
    expect(document.querySelector(".y-stack .y-waves")).toBeNull();
  });

  it("la de adelante va en superficie de marca y corre su acción", async () => {
    const onClick = vi.fn();
    render(<StackCards memoryKey="t2" label="Lo próximo" cards={cards(onClick)} />);
    const front = document.querySelector(".y-scard.is-front") as HTMLElement;
    expect(front).toHaveTextContent("Dentista");
    await userEvent.click(front);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("tocar una de atrás la trae adelante sin correr su acción", async () => {
    const onClick = vi.fn();
    render(<StackCards memoryKey="t3" label="Lo próximo" cards={cards(onClick)} />);
    await userEvent.click(screen.getByRole("button", { name: "Traer adelante: Yoga, 19 hs" }));
    expect(onClick).not.toHaveBeenCalled();
    const front = document.querySelector(".y-scard.is-front") as HTMLElement;
    expect(front).toHaveTextContent("Yoga");
    expect(front.style.getPropertyValue("--k")).toBe("0");
  });

  it("sin tinte no pone `--tint` en línea; con tinte, la carta lo lleva", () => {
    render(
      <StackCards
        memoryKey="t5"
        label="Pila"
        cards={[
          { id: "a", title: "Dentista", tint: "var(--tint-vida)" },
          { id: "b", title: "Yoga" },
        ]}
      />,
    );
    const front = document.querySelector(".y-scard.is-front") as HTMLElement;
    expect(front.style.getPropertyValue("--tint")).toBe("var(--tint-vida)");
    expect(front.style.getPropertyValue("--k")).toBe("0");
    const back = screen.getByRole("button", { name: "Traer adelante: Yoga" });
    expect(back.style.getPropertyValue("--tint")).toBe("");
  });

  it("la franja de atrás lleva el dato corto si lo hay; adelante, la meta entera", () => {
    render(
      <StackCards
        memoryKey="t6"
        label="Pila"
        cards={[
          { id: "a", meta: "El día", title: "Cómo te fue hoy" },
          { id: "b", meta: "Lo próximo · mañana 16 hs", tabMeta: "Mañana 16 hs", title: "Reunión" },
        ]}
      />,
    );
    const back = screen.getByRole("button", { name: "Traer adelante: Reunión, Mañana 16 hs" });
    expect(back.querySelector(".y-scard-tab span")).toHaveTextContent(/^Mañana 16 hs$/);
    expect(back.querySelector(".y-scard-meta")).toHaveTextContent("Lo próximo · mañana 16 hs");
  });

  it("recuerda cuál quedó adelante entre montajes, por clave", async () => {
    const { unmount } = render(<StackCards memoryKey="t4" label="Pila" cards={cards()} />);
    await userEvent.click(screen.getByRole("button", { name: "Traer adelante: Cena con Juli" }));
    unmount();
    render(<StackCards memoryKey="t4" label="Pila" cards={cards()} />);
    expect(document.querySelector(".y-scard.is-front")).toHaveTextContent("Cena con Juli");
  });
});
