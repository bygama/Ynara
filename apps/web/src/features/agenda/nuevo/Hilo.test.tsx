import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

describe("Hilo: recordatorios", () => {
  const props = () => ({
    events: [],
    now: at,
    label: "Día",
    onOpenEvent: vi.fn(),
    onToggleReminder: vi.fn(),
    onOpenReminder: vi.fn(),
  });

  it("el círculo lo da por hecho y el texto abre su hoja", async () => {
    const user = userEvent.setup();
    const p = props();
    render(<Hilo {...p} reminders={[pill]} />);
    await user.click(screen.getByRole("button", { name: "Hecho por hoy: Pastilla, 09:00" }));
    expect(p.onToggleReminder).toHaveBeenCalledWith(pill);
    expect(p.onOpenReminder).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Pastilla/ }));
    expect(p.onOpenReminder).toHaveBeenCalledWith(pill);
    expect(p.onToggleReminder).toHaveBeenCalledTimes(1);
  });

  it("la repetición de otro día no se da por hecha: la fila solo abre la hoja", async () => {
    const user = userEvent.setup();
    const p = props();
    const ahead = { ...pill, ahead: true };
    render(<Hilo {...p} reminders={[ahead]} />);
    expect(screen.getByText("Todos los días")).toBeInTheDocument();
    await user.click(screen.getByRole("button"));
    expect(p.onOpenReminder).toHaveBeenCalledWith(ahead);
    expect(p.onToggleReminder).not.toHaveBeenCalled();
  });
});
