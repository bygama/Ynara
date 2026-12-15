import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OptionCard } from "./OptionCard";

describe("OptionCard", () => {
  it("elegida, además del anillo lleva el tilde (forma, no solo color)", () => {
    const { rerender } = render(<OptionCard title="Ocupado" />);
    const card = screen.getByRole("button", { name: "Ocupado" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    // En reposo, el círculo vacío y sin tilde.
    expect(card.querySelector("svg")).toBeNull();

    rerender(<OptionCard title="Ocupado" selected />);
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(card.querySelector("svg")).not.toBeNull();
    // El tilde es decorativo: el estado lo dice `aria-pressed`, el nombre no cambia.
    expect(card).toHaveAccessibleName("Ocupado");
  });
});
