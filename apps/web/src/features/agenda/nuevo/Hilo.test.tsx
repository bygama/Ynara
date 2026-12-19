import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DayReminder } from "./day";
import { Hilo } from "./Hilo";

const at = new Date(2026, 11, 20, 9);
const pill: DayReminder = {
  id: "s",
  series: "s",
  text: "Pastilla",
  at,
  done: false,
  repeats: "todos los días",
};

describe("Hilo: recordatorios que se repiten", () => {
  it("el del día se da por hecho; el de otro día se ve pero no es un botón", () => {
    const props = { events: [], now: at, onOpenEvent: vi.fn(), onToggleReminder: vi.fn() };
    const { rerender } = render(<Hilo {...props} label="Día" reminders={[pill]} />);
    expect(
      screen.getByRole("button", { name: /todos los días: Pastilla\. Hecho ese día/ }),
    ).toBeInTheDocument();
    rerender(<Hilo {...props} label="Día" reminders={[{ ...pill, ahead: true }]} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Todos los días")).toBeInTheDocument();
    expect(screen.getByText("Recordatorio. Se marca hecho ese día.")).toHaveClass("sr-only");
  });
});
