import { fireEvent, render, screen } from "@testing-library/react";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { toDayEvents } from "./day";
import { EventSheet } from "./EventSheet";
import { Hilo } from "./Hilo";
import { Providers } from "./testing";

// jsdom no implementa showModal/close del <dialog>.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const base: AgendaEvent = {
  id: "0193d002-0000-4000-8000-000000000001",
  title: "Dentista",
  start_at: "2026-12-14T17:30:00-03:00",
  duration_min: 45,
  mode: null,
  status: "confirmed",
  location: null,
};
const google = { ...base, source: "google" } as AgendaEvent;
const NOW = new Date("2026-12-14T12:00:00-03:00");

function day(event: AgendaEvent) {
  const [first] = toDayEvents([{ master: event, start_at: event.start_at, recurring: false }]);
  if (!first) throw new Error("sin evento");
  return first;
}

describe("eventos importados de Google (ADR-041 D4)", () => {
  it("el hilo marca el evento de Google y no el propio", () => {
    render(
      <Hilo
        events={[day(google), { ...day(base), key: "k2", id: "2", title: "Gym" }]}
        reminders={[]}
        now={NOW}
        onOpenEvent={() => {}}
        onToggleReminder={() => {}}
        onOpenReminder={() => {}}
        label="Hilo"
      />,
    );
    expect(screen.getAllByText(/, de Google Calendar/)).toHaveLength(1);
  });

  it("la hoja de un evento de Google no ofrece borrar y dice que es de solo lectura", () => {
    render(<EventSheet event={day(google)} now={NOW} onClose={() => {}} onDelete={() => {}} />, {
      wrapper: Providers,
    });
    expect(screen.queryByRole("button", { name: /Borrar/ })).not.toBeInTheDocument();
    expect(screen.getByText(/solo lectura/)).toBeInTheDocument();
  });

  it("la de un evento propio sigue ofreciendo borrar", () => {
    const onDelete = vi.fn();
    render(<EventSheet event={day(base)} now={NOW} onClose={() => {}} onDelete={onDelete} />, {
      wrapper: Providers,
    });
    fireEvent.click(screen.getByRole("button", { name: "Borrar" }));
    expect(onDelete).toHaveBeenCalled();
  });
});
