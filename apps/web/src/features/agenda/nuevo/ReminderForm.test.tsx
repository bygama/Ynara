import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const expand = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/agenda/expand", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ynara/core/features/agenda/expand")>();
  expand.mockImplementation(real.expand);
  return { ...real, expand };
});

const { ReminderForm } = await import("./ReminderForm");

// Lunes 14 de diciembre de 2026.
const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m);
const form = (now: Date) => (
  <ReminderForm
    initial={{ text: "Regar", at: at(19), rule: "FREQ=DAILY" }}
    now={now}
    submit="Guardar"
    failed="No pude."
    onSubmit={async () => {}}
    onCancel={() => {}}
  />
);

beforeEach(() => {
  expand.mockClear();
});

it("la primera fecha se busca una vez, y no de nuevo con cada minuto", () => {
  const { rerender } = render(form(at(12)));
  expect(screen.getByText(/^Regar · Hoy 19 hs/i)).toBeInTheDocument();
  expect(expand).toHaveBeenCalledTimes(1);
  rerender(form(at(12, 1)));
  expect(expand).toHaveBeenCalledTimes(1);
});
