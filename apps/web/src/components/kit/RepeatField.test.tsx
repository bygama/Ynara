import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { RepeatField } from "./RepeatField";

/** Lo que acepta `clean_rrule` del backend para lo que arma esta pieza. */
const VALID =
  /^RRULE:FREQ=(DAILY|WEEKLY;BYDAY=(MO|TU|WE|TH|FR|SA|SU)(,(MO|TU|WE|TH|FR|SA|SU))*)(;UNTIL=\d{8})?$/;
const NOW = new Date(2026, 11, 29, 12);
/** Un martes. */
const START = new Date(2027, 0, 5, 9);

function setup(initial: string | null) {
  const onChange = vi.fn();
  function Demo() {
    const [value, setValue] = useState(initial);
    return (
      <RepeatField
        value={value}
        start={START}
        now={NOW}
        onChange={(rule) => {
          onChange(rule);
          setValue(rule);
        }}
      />
    );
  }
  render(<Demo />);
  return { onChange, user: userEvent.setup() };
}
const radio = (name: string) => screen.getByRole("radio", { name });
const box = (name: string) => screen.getByRole("checkbox", { name });

describe("RepeatField", () => {
  it("arma una regla válida con cada opción y la dice en palabras", async () => {
    const { onChange, user } = setup(null);
    expect(radio("Nunca")).toBeChecked();
    expect(screen.queryByRole("radiogroup", { name: "Hasta cuándo" })).not.toBeInTheDocument();
    await user.click(radio("Todos los días"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=DAILY");
    expect(screen.getByRole("status")).toHaveTextContent("Todos los días");
    await user.click(radio("De lunes a viernes"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
    await user.click(radio("Nunca"));
    expect(onChange).toHaveBeenLastCalledWith(null);
    // Los días sueltos arrancan por el día de la semana en que empieza.
    await user.click(radio("Elegir días"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=WEEKLY;BYDAY=TU");
    await user.click(box("Jueves"));
    await user.click(box("Lunes"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,TH");
    await user.click(box("Miércoles"));
    await user.click(box("Viernes"));
    // De lunes a viernes, pero elegidos uno por uno: la lista sigue abierta.
    expect(radio("Elegir días")).toBeChecked();
    expect(box("Viernes")).toBeChecked();
    for (const [rule] of onChange.mock.calls) if (rule) expect(rule).toMatch(VALID);
  });

  it("no deja una regla sin días", async () => {
    const { onChange, user } = setup("RRULE:FREQ=WEEKLY;BYDAY=SA");
    await user.click(box("Sábado"));
    expect(onChange).not.toHaveBeenCalled();
    expect(box("Sábado")).toBeChecked();
    expect(screen.getByRole("alert")).toHaveTextContent("Dejá al menos un día");
  });

  it("se corta en un día, que se cambia con el calendario, y se vuelve a abrir", async () => {
    const { onChange, user } = setup("RRULE:FREQ=DAILY");
    await user.click(radio("Hasta un día"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=DAILY;UNTIL=20270205");
    await user.click(screen.getByRole("button", { name: "Hasta el 5 de febrero de 2027" }));
    await user.click(screen.getByRole("button", { name: /^Viernes 12 de febrero/ }));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=DAILY;UNTIL=20270212");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    await user.click(radio("De lunes a viernes"));
    expect(onChange).toHaveBeenLastCalledWith(
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20270212",
    );
    await user.click(radio("Siempre"));
    expect(onChange).toHaveBeenLastCalledWith("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
  });

  it.each([
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270601", "El 5 de cada mes"],
    ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", /^Cada 2\ssemanas$/],
    ["RRULE:FREQ=MONTHLY;BYDAY=1MO", "Una vez por mes"],
    ["RRULE:FREQ=DAILY;COUNT=10", "Como está ahora"],
  ])("%s no se toca, y se puede volver a ella", async (rule, words) => {
    const { onChange, user } = setup(rule);
    const other = screen.getByRole("radio", { name: words });
    expect(other).toBeChecked();
    expect(screen.queryByRole("radiogroup", { name: "Hasta cuándo" })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    await user.click(radio("Nunca"));
    await user.click(screen.getByRole("radio", { name: words }));
    expect(onChange).toHaveBeenLastCalledWith(rule);
  });
});
