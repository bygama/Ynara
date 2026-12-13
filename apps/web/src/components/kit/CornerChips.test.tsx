import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CornerChips } from "./CornerChips";

describe("CornerChips", () => {
  it("es una sección con título y sus chips", () => {
    render(
      <CornerChips
        title="Pedile a Ynara"
        chips={[
          { id: "a", label: "Mi día", onClick: vi.fn() },
          { id: "b", label: "Hablar", primary: true, onClick: vi.fn() },
        ]}
      />,
    );
    expect(screen.getByRole("region", { name: "Pedile a Ynara" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hablar" })).toHaveClass("is-primary");
  });

  it("un chip con `pressed` es un filtro", () => {
    render(
      <CornerChips
        title="Filtros"
        chips={[
          { id: "todo", label: "Todo", pressed: true, onClick: vi.fn() },
          { id: "hechos", label: "Hechos", pressed: false, onClick: vi.fn() },
          { id: "otro", label: "Sin estado", onClick: vi.fn() },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Todo" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Hechos" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Sin estado" })).not.toHaveAttribute("aria-pressed");
  });

  it("el subtítulo describe al chip sin cambiarle el nombre", () => {
    render(
      <CornerChips
        title="Sugerencias"
        chips={[
          { id: "a", label: "Ordenar la semana", sub: "Tenés 3 cosas sin hora", onClick: vi.fn() },
          { id: "b", label: "Hablar", primary: true, sub: "Por voz", onClick: vi.fn() },
          { id: "c", label: "Buscar", onClick: vi.fn() },
        ]}
      />,
    );
    const chip = screen.getByRole("button", { name: "Ordenar la semana" });
    expect(chip).toHaveAccessibleDescription("Tenés 3 cosas sin hora");
    expect(chip).toHaveClass("has-sub");
    expect(chip.querySelector(".y-cchip-sub")).toHaveTextContent("Tenés 3 cosas sin hora");
    expect(screen.getByRole("button", { name: "Hablar" })).toHaveAccessibleDescription("Por voz");
    const plain = screen.getByRole("button", { name: "Buscar" });
    expect(plain).not.toHaveAttribute("aria-describedby");
    expect(plain).not.toHaveClass("has-sub");
  });

  it("tocar un chip corre su acción", async () => {
    const onClick = vi.fn();
    render(<CornerChips title="Atajos" chips={[{ id: "a", label: "Buscar", onClick }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Buscar" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("sin medida (todo entra) no muestra el paginado", () => {
    render(
      <CornerChips
        title="Atajos"
        chips={Array.from({ length: 8 }, (_, i) => ({
          id: String(i),
          label: `Chip ${i}`,
          onClick: vi.fn(),
        }))}
      />,
    );
    expect(screen.queryByRole("group", { name: "Páginas" })).not.toBeInTheDocument();
  });
});
