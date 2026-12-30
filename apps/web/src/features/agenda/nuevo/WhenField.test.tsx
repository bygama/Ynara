import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { atWhen, WhenField, type WhenValue, whenOfDate } from "./WhenField";

// Lunes 14 de diciembre de 2026, 12:00.
const NOW = new Date(2026, 11, 14, 12, 0);

function setup(start = new Date(2026, 11, 14, 15, 0), now = NOW) {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState<WhenValue>(() => whenOfDate(start));
    return (
      <WhenField
        value={value}
        now={now}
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
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 14, 15, 0), undefined);
  });

  it("tecla por tecla no salta de día: «a las 18» pasa por «a las 1», que ya fue", async () => {
    const now = new Date(2026, 11, 14, 15, 0);
    const { onChange, user } = setup(new Date(2026, 11, 14, 16, 0), now);
    await user.type(screen.getByLabelText("Cuándo"), "a las 18");
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 14, 18, 0), undefined);
    expect(screen.getByRole("radio", { name: "Hoy" })).toBeChecked();
  });

  it("un número suelto después del día es la hora; si sobra otro, no se entiende", async () => {
    const { onChange, user } = setup();
    const text = screen.getByLabelText("Cuándo");
    await user.type(text, "mañana 18");
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 15, 18, 0), undefined);
    await user.clear(text);
    await user.type(text, "mañana 45");
    expect(screen.getByRole("status")).toHaveTextContent(/^No entendí cuándo/);
  });

  it("entiende «pm», «am» y «hs» pegados o separados", async () => {
    const { onChange, user } = setup();
    const text = screen.getByLabelText("Cuándo");
    const tomorrow = (h: number, m = 0) => new Date(2026, 11, 15, h, m);
    for (const [said, at] of [
      ["5pm", new Date(2026, 11, 14, 17, 0)],
      ["17hs", new Date(2026, 11, 14, 17, 0)],
      ["mañana 5 pm", tomorrow(17)],
      ["mañana a las 5pm", tomorrow(17)],
      ["mañana 5:30 p. m.", tomorrow(17, 30)],
      ["mañana 5 am", tomorrow(5)],
      ["mañana 12 pm", tomorrow(12)],
      ["mañana 12 am", tomorrow(0)],
      ["15/12 5pm", tomorrow(17)],
    ] as const) {
      await user.clear(text);
      await user.click(text);
      await user.paste(said);
      expect(onChange, said).toHaveBeenLastCalledWith(at, undefined);
      expect(screen.getByRole("status"), said).toHaveTextContent(/^Entendí/);
    }
    // Una punta sola no aclara la otra: no se adivina.
    for (const said of ["mañana de 5 a 7 pm", "mañana 19 a 20", "mañana 17 pm"]) {
      await user.clear(text);
      await user.click(text);
      await user.paste(said);
      expect(screen.getByRole("status"), said).toHaveTextContent(/^No entendí cuándo/);
    }
  });

  it("las fechas con número siguen siendo fechas", async () => {
    const { onChange, user } = setup();
    const text = screen.getByLabelText("Cuándo");
    for (const [said, day] of [
      ["el viernes 18", new Date(2026, 11, 18, 15, 0)],
      ["el 14 de enero de 2027", new Date(2027, 0, 14, 15, 0)],
      ["15/1/2027", new Date(2027, 0, 15, 15, 0)],
    ] as const) {
      await user.clear(text);
      await user.type(text, said);
      expect(onChange).toHaveBeenLastCalledWith(day, undefined);
    }
  });

  it("si el valor cambia desde afuera, lo escrito se va", async () => {
    const user = userEvent.setup();
    function Host() {
      const [value, setValue] = useState<WhenValue>(() => whenOfDate(NOW));
      return (
        <>
          <WhenField value={value} now={NOW} onChange={setValue} />
          <button type="button" onClick={() => setValue(whenOfDate(new Date(2026, 11, 15, 9, 0)))}>
            Pasarlo
          </button>
        </>
      );
    }
    render(<Host />);
    await user.type(screen.getByLabelText("Cuándo"), "hoy a las 18");
    expect(screen.getByRole("status")).toHaveTextContent("Entendí hoy 18 hs.");
    await user.click(screen.getByRole("button", { name: "Pasarlo" }));
    expect(screen.getByLabelText("Cuándo")).toHaveValue("");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("los botones eligen el día sin tocar la hora", async () => {
    const { onChange, user } = setup();
    await user.click(screen.getByRole("radio", { name: "La semana que viene" }));
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 11, 21, 15, 0), undefined);
  });
});
