import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryQuote } from "./MemoryQuote";

/** jsdom no tiene layout: se simula cuánto mide la cita entera y cuánto muestra. */
function fakeHeights(scroll: number, client: number) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scroll);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(client);
}

describe("MemoryQuote", () => {
  afterEach(() => vi.restoreAllMocks());

  it("si entra entera, no ofrece «Leer más»", () => {
    fakeHeights(96, 96);
    render(<MemoryQuote text="Rendís mejor estudiando a la mañana." />);
    expect(screen.getByText("«Rendís mejor estudiando a la mañana.»")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Leer más" })).toBeNull();
  });

  it("si se corta, «Leer más» la abre entera y «Leer menos» la vuelve a cortar", async () => {
    fakeHeights(480, 144);
    render(<MemoryQuote text="Un resumen de charla muy largo." />);
    const quote = screen.getByText("«Un resumen de charla muy largo.»");
    const more = screen.getByRole("button", { name: "Leer más" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(more).toHaveAttribute("aria-controls", quote.id);
    expect(quote).not.toHaveClass("is-open");

    await userEvent.click(more);
    expect(quote).toHaveClass("is-open");
    const less = screen.getByRole("button", { name: "Leer menos" });
    expect(less).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(less);
    expect(quote).not.toHaveClass("is-open");
    expect(screen.getByRole("button", { name: "Leer más" })).toBeInTheDocument();
  });
});
