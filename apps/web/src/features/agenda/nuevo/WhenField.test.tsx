import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { atWhen, WhenField, type WhenValue, whenOfDate } from "./WhenField";

// Lunes 14 de diciembre de 2026, 12:00.
const NOW = new Date(2026, 11, 14, 12, 0);

function setup(start = new Date(2026, 11, 14, 15, 0)) {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState<WhenValue>(() => whenOfDate(start));
    return (
      <WhenField
        value={value}
        now={NOW}
        onChange={(next, mins) => {
          onChange(atWhen(next), mins);
          setValue(next);
        }}
      />
    );
  }
  render(<Host />);
  return { onChange, user: userEvent.setup() };
}

describe("el campo de cuándo", () => {
  it("escrito: elige el día, la hora y cuánto dura, y dice lo que entendió", async () => {
    const { onChange, user } = setup();
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("mañana de 10 a 12");
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 15, 10, 0), 120);
    expect(screen.getByRole("status")).toHaveTextContent("Entendí mañana 10 hs.");
    expect(screen.getByRole("radio", { name: "Mañana" })).toBeChecked();
    expect(screen.getByLabelText("Hora")).toHaveValue("10:00");
  });

  it("solo un día deja la hora que estaba; solo una hora deja el día", async () => {
    const { onChange, user } = setup(new Date(2026, 11, 17, 15, 0));
    const text = screen.getByLabelText("Cuándo");
    await user.click(text);
    await user.paste("a las 19");
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 17, 19, 0), undefined);
    await user.clear(text);
    await user.click(text);
    await user.paste("mañana");
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 15, 19, 0), undefined);
  });

  it("si no entiende lo dice y no cambia nada", async () => {
    const { onChange, user } = setup();
    await user.click(screen.getByLabelText("Cuándo"));
    await user.paste("cuando pueda");
    expect(screen.getByRole("status")).toHaveTextContent(/^No entendí cuándo/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("los botones eligen el día sin tocar la hora", async () => {
    const { onChange, user } = setup();
    await user.click(screen.getByRole("radio", { name: "La semana que viene" }));
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 21, 15, 0), undefined);
  });
});
