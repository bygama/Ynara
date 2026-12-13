import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { beforeAll, describe, expect, it } from "vitest";
import { EventEditSheet } from "./EventEditSheet";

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

function renderSheet(event: AgendaEvent) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EventEditSheet event={event} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

describe("EventEditSheet (diseño de siempre) con eventos de Google", () => {
  it("un evento importado se ve de solo lectura: sin form, sin guardar ni eliminar", () => {
    renderSheet({ ...base, source: "google" });
    expect(screen.getByText(/solo lectura/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Guardar|Eliminar/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Título")).not.toBeInTheDocument();
  });

  it("uno propio sigue editable", () => {
    renderSheet({ ...base, source: "ynara" });
    expect(screen.getByLabelText("Título")).toBeInTheDocument();
  });
});
