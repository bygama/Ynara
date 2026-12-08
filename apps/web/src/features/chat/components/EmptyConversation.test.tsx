import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { startersFor } from "../starters";
import { EmptyConversation } from "./EmptyConversation";

describe("EmptyConversation — arranques", () => {
  it("una línea según el momento del día", () => {
    render(<EmptyConversation mode="vida" onSend={vi.fn()} />);
    const { line } = startersFor("vida", new Date());
    expect(screen.getByRole("heading", { name: line })).toBeInTheDocument();
  });

  it("dos arranques como botones accesibles", () => {
    render(<EmptyConversation mode="vida" onSend={vi.fn()} />);
    const list = screen.getByRole("list", { name: "Para arrancar" });
    const buttons = within(list).getAllByRole("button");
    expect(buttons).toHaveLength(2);
  });

  it("tocar un arranque manda su texto exacto", async () => {
    const onSend = vi.fn();
    render(<EmptyConversation mode="productividad" onSend={onSend} />);
    const [firstButton] = screen.getAllByRole("button");
    if (!firstButton) throw new Error("sin arranques");
    await userEvent.click(firstButton);
    expect(onSend).toHaveBeenCalledWith(firstButton.textContent);
  });

  it("cada modo muestra arranques distintos (no comparte texto entre modos)", () => {
    const { unmount } = render(<EmptyConversation mode="vida" onSend={vi.fn()} />);
    const vidaTexts = screen.getAllByRole("button").map((b) => b.textContent);
    unmount();

    render(<EmptyConversation mode="estudio" onSend={vi.fn()} />);
    const estudioTexts = screen.getAllByRole("button").map((b) => b.textContent);

    const overlap = vidaTexts.filter((t) => estudioTexts.includes(t));
    expect(overlap).toHaveLength(0);
  });
});
