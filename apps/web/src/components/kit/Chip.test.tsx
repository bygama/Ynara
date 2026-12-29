import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Chip, ChipGroup } from "./Chip";

const OPTIONS = [
  { value: "l", label: "Lunes" },
  { value: "m", label: "Martes", disabled: true },
  { value: "x", label: "Miércoles" },
] as const;

describe("Chip", () => {
  it("se prende, y el que se quita dice qué quita", async () => {
    const onClick = vi.fn();
    const onRemove = vi.fn();
    render(
      <>
        <Chip pressed onClick={onClick}>
          Hoy
        </Chip>
        <Chip onRemove={onRemove} removeLabel="Quitar Estudio">
          Estudio
        </Chip>
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Hoy", pressed: true }));
    await userEvent.click(screen.getByRole("button", { name: "Quitar Estudio" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("ChipGroup", () => {
  it("de a uno: una parada de Tab, las flechas eligen y saltean lo apagado", async () => {
    const user = userEvent.setup();
    const changes = vi.fn();
    function Demo() {
      const [v, setV] = useState<string | null>(null);
      return (
        <ChipGroup
          label="Día"
          options={OPTIONS}
          value={v}
          onChange={(next) => {
            changes(next);
            setV(next);
          }}
        />
      );
    }
    render(<Demo />);
    expect(screen.getByRole("radiogroup", { name: "Día" })).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole("radio", { name: "Lunes" })).toHaveFocus();
    expect(changes).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Miércoles", checked: true })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Lunes", checked: true })).toHaveFocus();
    await user.keyboard("{End}");
    expect(changes.mock.calls.map((c) => c[0])).toEqual(["x", "l", "x"]);
    await user.tab();
    expect(document.body).toHaveFocus();
  });

  it("de a varios: casillas que se suman y se sacan, en el orden de las opciones", async () => {
    const user = userEvent.setup();
    const changes = vi.fn();
    const { rerender } = render(
      <ChipGroup label="Días" multiple options={OPTIONS} value={["x"]} onChange={changes} />,
    );
    await user.tab();
    await user.keyboard(" ");
    expect(changes).toHaveBeenLastCalledWith(["l", "x"]);
    rerender(
      <ChipGroup label="Días" multiple options={OPTIONS} value={["l", "x"]} onChange={changes} />,
    );
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
    await user.click(screen.getByRole("checkbox", { name: "Lunes" }));
    expect(changes).toHaveBeenLastCalledWith(["x"]);
  });
});
