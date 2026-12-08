import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { JumpToBottomButton } from "./JumpToBottomButton";

describe("JumpToBottomButton", () => {
  it("oculto queda montado (para fundirse) pero no se ve, no se toca ni se alcanza con el Tab", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(<JumpToBottomButton visible={false} onClick={onClick} />);

    expect(screen.queryByRole("button", { name: "Ir al final" })).toBeNull();
    const hidden = screen.getByLabelText("Ir al final");
    expect(hidden).toHaveClass("opacity-0", "pointer-events-none");
    await user.tab();
    expect(hidden).not.toHaveFocus();

    rerender(<JumpToBottomButton visible onClick={onClick} />);
    const shown = screen.getByRole("button", { name: "Ir al final" });
    expect(shown).toHaveClass("opacity-100");
    await user.click(shown);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("toca 44 px y solo funde opacidad y color (nada se traslada)", () => {
    render(<JumpToBottomButton visible onClick={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Ir al final" });
    expect(button).toHaveClass("h-11", "w-11");
    expect(button.className).toContain("transition-[opacity,background-color,color]");
    expect(button.className).not.toContain("anim-");
  });
});
