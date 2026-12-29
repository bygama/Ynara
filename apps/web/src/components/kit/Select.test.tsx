import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Field } from "./Field";
import { Combobox, Select } from "./Select";

const CITIES = [
  { value: "cba", label: "Córdoba" },
  { value: "mdz", label: "Mendoza", disabled: true },
  { value: "mdp", label: "Mar del Plata", hint: "Buenos Aires" },
  { value: "slt", label: "Salta" },
];

function Demo({ search, onChange }: { search?: boolean; onChange?: (v: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  const Piece = search ? Combobox : Select;
  return (
    <Field label="Ciudad" error={value ? null : "Elegí una ciudad."}>
      {(control) => (
        <Piece
          {...control}
          label="Ciudad"
          options={CITIES}
          value={value}
          onChange={(v) => {
            onChange?.(v);
            setValue(v);
          }}
        />
      )}
    </Field>
  );
}

describe("Select", () => {
  it("enlazado al campo, se elige con el teclado y el foco vuelve", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Demo onChange={onChange} />);
    const box = screen.getByRole("combobox", { name: "Ciudad" });
    expect(box).toHaveTextContent("Elegí una opción");
    expect(box).toBeInvalid();
    expect(box).toHaveAccessibleDescription("Elegí una ciudad.");
    await user.tab();
    await user.keyboard("{ArrowDown}");
    const list = screen.getByRole("listbox", { name: "Ciudad" });
    expect(list).toHaveFocus();
    const active = () => document.getElementById(list.getAttribute("aria-activedescendant") ?? "");
    expect(active()).toHaveTextContent("Córdoba");
    await user.keyboard("{ArrowDown}");
    expect(active()).toHaveTextContent("Mar del Plata");
    await user.keyboard("{End}{ArrowDown}");
    expect(active()).toHaveTextContent("Salta");
    await user.keyboard("c");
    expect(active()).toHaveTextContent("Córdoba");
    await user.keyboard("{End}{Enter}");
    expect(onChange.mock.calls).toEqual([["slt"]]);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(box).toHaveFocus();
    expect(box).toHaveTextContent("Salta");
  });

  it("marca la elegida, y lo apagado no se elige", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Select label="Ciudad" options={CITIES} value="cba" onChange={onChange} />);
    await user.click(screen.getByRole("combobox", { name: "Ciudad" }));
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Córdoba");
    await user.click(screen.getByRole("option", { name: "Mendoza" }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("option", { name: /Salta/ }));
    expect(onChange).toHaveBeenCalledWith("slt");
  });
});

describe("Combobox", () => {
  it("busca sin tildes, dice cuántas quedan y elige con Enter", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Demo search onChange={onChange} />);
    await user.click(screen.getByRole("combobox", { name: "Ciudad" }));
    const find = screen.getByRole("combobox", { name: "Buscar" });
    expect(find).toHaveFocus();
    await user.paste("cordoba");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByText("1 opción")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("cba");
    expect(screen.getByRole("combobox", { name: "Ciudad" })).toHaveFocus();
  });

  it("si no hay nada, ofrece volver a ver todas", async () => {
    const user = userEvent.setup();
    render(<Demo search />);
    await user.click(screen.getByRole("combobox", { name: "Ciudad" }));
    await user.paste("tokio");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ver todas las opciones" }));
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(screen.getByRole("combobox", { name: "Buscar" })).toHaveFocus();
  });
});
