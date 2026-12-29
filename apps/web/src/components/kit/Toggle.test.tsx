import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { Checkbox, RadioGroup, Switch } from "./Toggle";

describe("Switch", () => {
  it("cambia con el teclado; ocupado no cambia y conserva el foco", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Switch label="Avisos" checked={false} onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "Avisos", checked: false });
    await user.tab();
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith(true);
    rerender(<Switch label="Avisos" checked busy onChange={onChange} />);
    await user.keyboard(" ");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(control).toHaveFocus();
    expect(control).toBeChecked();
  });
});

describe("Checkbox y RadioGroup", () => {
  it("la explicación describe la casilla sin meterse en el nombre, y sirve con React Hook Form", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    function Demo() {
      const { register, handleSubmit } = useForm({ defaultValues: { ok: false } });
      return (
        <form onSubmit={handleSubmit((v) => saved(v))}>
          <Checkbox label="Todo el día" hint="Sin hora de inicio" {...register("ok")} />
          <button type="submit">Guardar</button>
        </form>
      );
    }
    render(<Demo />);
    const box = screen.getByRole("checkbox", { name: "Todo el día" });
    expect(box).toHaveAccessibleDescription("Sin hora de inicio");
    await user.click(screen.getByText("Sin hora de inicio"));
    expect(box).toBeChecked();
    await user.click(screen.getByRole("button"));
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith({ ok: true }));
  });

  it("las opciones se mueven con las flechas", async () => {
    const user = userEvent.setup();
    function Demo() {
      const [v, setV] = useState<"a" | "b" | null>("a");
      return (
        <RadioGroup
          label="Aviso"
          value={v}
          onChange={setV}
          options={[
            { value: "a", label: "Nunca" },
            { value: "b", label: "Siempre", hint: "También de noche" },
          ]}
        />
      );
    }
    render(<Demo />);
    expect(screen.getByRole("radiogroup", { name: "Aviso" })).toBeInTheDocument();
    await user.tab();
    await user.keyboard("{ArrowDown}");
    const second = screen.getByRole("radio", { name: "Siempre" });
    expect(second).toBeChecked();
    expect(second).toHaveFocus();
  });
});
