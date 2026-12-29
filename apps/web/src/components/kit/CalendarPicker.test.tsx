import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CalendarPicker } from "./CalendarPicker";
import { addMonths, monthWeeks } from "./dates";

const NOW = new Date(2026, 11, 29, 15);
const day = (name: string | RegExp) => screen.getByRole("button", { name });

describe("CalendarPicker", () => {
  it("nombra cada día, marca hoy, el elegido y lo agendado", () => {
    render(
      <CalendarPicker
        value={new Date(2026, 11, 30, 9)}
        onChange={() => {}}
        now={NOW}
        busy={(d) => (d.getDate() === 28 ? 2 : 0)}
      />,
    );
    expect(screen.getByRole("grid", { name: "Diciembre 2026" })).toBeInTheDocument();
    expect(day("Martes 29 de diciembre")).toHaveAttribute("aria-current", "date");
    expect(screen.getByRole("gridcell", { selected: true })).toHaveTextContent("30");
    expect(day("Lunes 28 de diciembre, 2 cosas agendadas")).toBeInTheDocument();
    expect(day("Viernes 1 de enero de 2027")).toBeInTheDocument();
  });

  it("se recorre con el teclado, cambia de mes con el foco y Enter elige", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onMonthChange = vi.fn();
    render(
      <CalendarPicker value={null} onChange={onChange} onMonthChange={onMonthChange} now={NOW} />,
    );
    await user.tab();
    await user.tab();
    await user.tab();
    expect(day("Martes 29 de diciembre")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(day("Lunes 28 de diciembre")).toHaveFocus();
    await user.keyboard("{End}");
    expect(day("Domingo 3 de enero de 2027")).toHaveFocus();
    expect(screen.getByRole("grid", { name: "Enero 2027" })).toBeInTheDocument();
    expect(onMonthChange).toHaveBeenCalledWith(new Date(2027, 0, 1));
    await user.keyboard("{PageDown}{ArrowDown}{ArrowLeft}");
    expect(day("Martes 9 de febrero de 2027")).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith(new Date(2027, 1, 9));
  });

  it("antes del mínimo no se elige", async () => {
    const onChange = vi.fn();
    render(<CalendarPicker value={null} min={NOW} onChange={onChange} now={NOW} />);
    await userEvent.click(day("Lunes 28 de diciembre"));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(day("Martes 29 de diciembre"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("cuenta bien las semanas y los meses cortos", () => {
    expect(monthWeeks(new Date(2027, 1, 10))).toHaveLength(4);
    expect(monthWeeks(new Date(2026, 10, 1))).toHaveLength(6);
    expect(addMonths(new Date(2027, 0, 31), 1)).toEqual(new Date(2027, 1, 28));
  });
});
