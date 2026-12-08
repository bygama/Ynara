import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ModeChip } from "./ModeChip";

describe("ModeChip", () => {
  it("muestra el label canónico del modo", () => {
    render(<ModeChip modeId="productividad" />);
    expect(screen.getByText("Productividad")).toBeInTheDocument();
  });

  it("permite override del label", () => {
    render(<ModeChip modeId="estudio" label="Modo: Estudio" />);
    expect(screen.getByText("Modo: Estudio")).toBeInTheDocument();
  });

  it("pinta el dot con la marca del modo (aclarada en Noche, §2.3)", () => {
    const { container } = render(<ModeChip modeId="memoria" />);
    const dot = container.querySelector<HTMLElement>("[aria-hidden]");
    expect(dot).not.toBeNull();
    expect(dot?.style.backgroundColor).toBe("var(--mode-memoria-mark)");
  });

  it("variante soft: pill sobre bg-soft, sin borde (header de Hoy)", () => {
    const { container } = render(<ModeChip modeId="vida" variant="soft" label="Modo: Vida" />);
    expect(screen.getByText("Modo: Vida")).toBeInTheDocument();
    const pill = container.firstElementChild as HTMLElement;
    expect(pill.className).toContain("bg-[var(--color-bg-soft)]");
    expect(pill.className).not.toContain("border-[var(--color-border)]");
  });
});
