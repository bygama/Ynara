import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { parseDuration, parseTime } from "./dates";
import { DurationField, TimePicker } from "./TimePicker";

describe("leer horas y duraciones", () => {
  it.each([
    ["9", "09:00"],
    ["930", "09:30"],
    ["9:30", "09:30"],
    ["21.15", "21:15"],
    ["19 hs", "19:00"],
    ["9 pm", "21:00"],
    ["12 am", "00:00"],
    ["24", null],
    ["9:75", null],
    ["mañana", null],
    ["", null],
  ])("%s es %s", (text, time) => expect(parseTime(text)).toBe(time));

  it.each([
    ["45", 45],
    ["90 min", 90],
    ["1:30", 90],
    ["1 h 30", 90],
    ["1h30min", 90],
    ["2,5 h", 150],
    ["5 horas", 300],
    ["0", null],
    ["un rato", null],
    ["", null],
  ])("%s dura %s", (text, min) => expect(parseDuration(text)).toBe(min));
});

describe("TimePicker", () => {
  function Demo({ onChange }: { onChange?: (t: string | null) => void }) {
    const [value, setValue] = useState<string | null>(null);
    return (
      <TimePicker
        label="Hora"
        value={value}
        onChange={(t) => {
          onChange?.(t);
          setValue(t);
        }}
      />
    );
  }

  it("acepta escribir cualquier hora y avisa la que no entiende sin borrarla", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Demo onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Hora" });
    await user.click(input);
    await user.paste("1907");
    await user.tab();
    expect(input).toHaveValue("19:07");
    expect(onChange).toHaveBeenLastCalledWith("19:07");
    await user.clear(input);
    await user.paste("tarde");
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input).toHaveValue("tarde");
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription("No entendí esa hora. Escribila así: 9:30.");
  });

  it("se elige de a 15 minutos con las flechas, cerca de lo escrito", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Demo onChange={onChange} />
      </form>,
    );
    const input = screen.getByRole("combobox", { name: "Hora" });
    await user.click(input);
    expect(screen.getAllByRole("option")).toHaveLength(96);
    await user.paste("10");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    const active = document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
    expect(active).toHaveTextContent("10:15");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("10:15");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.click(input);
    await user.click(screen.getByRole("option", { name: "18:45" }));
    expect(onChange).toHaveBeenLastCalledWith("18:45");
  });
});

describe("DurationField", () => {
  it("dice a qué hora termina y acepta más de tres horas", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Demo() {
      const [value, setValue] = useState<number | null>(60);
      return (
        <DurationField
          label="Dura"
          value={value}
          start={new Date(2027, 0, 5, 21, 30)}
          onChange={(m) => {
            onChange(m);
            setValue(m);
          }}
        />
      );
    }
    render(<Demo />);
    expect(screen.getByRole("radio", { name: "1 h" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Termina a las 22:30");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Otra" }));
    const input = screen.getByRole("textbox", { name: "Duración" });
    await user.clear(input);
    await user.paste("5 h");
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith(300);
    expect(screen.getByRole("status")).toHaveTextContent("Termina a las 2:30 del día siguiente");
    await user.clear(input);
    await user.paste("un rato");
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input).toBeInvalid();
    await user.click(screen.getByRole("radio", { name: "2 h" }));
    expect(onChange).toHaveBeenLastCalledWith(120);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("un valor que no está en los chips abre en «Otra»", () => {
    render(<DurationField label="Dura" value={240} onChange={() => {}} />);
    expect(screen.getByRole("radio", { name: "Otra" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Duración" })).toHaveValue("4 h");
  });
});
