import { render, screen } from "@testing-library/react";
import type { Action } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { MessageActions, NOT_WIRED } from "./MessageActions";

function action(
  name: string,
  args: Action["arguments"] = {},
  result: Action["result"] = { id: "x" },
  id = "a1",
): Action {
  return { id, name, arguments: args, result };
}

describe("MessageActions", () => {
  it("dice qué agendó con el título y el día que ya vienen en la acción", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {
            title: "Café con Carla",
            start_at: "2026-05-20T15:00:00Z",
          }),
        ]}
      />,
    );
    // La hora sale en la zona de quien lee: se chequea el día y la forma, no la hora exacta.
    expect(
      screen.getByText(/^Agendado: «Café con Carla», \S+ \d+ \S+, \d{2}:\d{2}\.$/),
    ).toBeVisible();
  });

  it("sin datos, la frase se acorta en vez de inventar", () => {
    render(<MessageActions actions={[action("calendar.create_event")]} />);
    expect(screen.getByText("Agendado.")).toBeInTheDocument();
  });

  it("un evento de día completo dice solo el día", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {
            title: "Feriado",
            start_at: "2026-05-25T12:00:00Z",
            all_day: true,
          }),
        ]}
      />,
    );
    expect(screen.getByText(/^Agendado: «Feriado», \S+ \d+ \S+\.$/)).toBeInTheDocument();
  });

  it("dice qué guardó en la memoria", () => {
    render(<MessageActions actions={[action("memory.write", { content: "Me gusta Kubrick" })]} />);
    expect(screen.getByText("Guardado en tu memoria: «Me gusta Kubrick».")).toBeInTheDocument();
  });

  it.each([
    "calendar.create_event",
    "calendar.list_events",
    "task.create_task",
    "task.list_tasks",
    "reminder.set",
    "reminder.list",
    "memory.add",
    "memory.write",
    "memory.search",
    "memory.update",
    "memory.delete",
    "tool.desconocida",
  ])("un stub sin efecto (%s) no se cuenta como hecho", (name) => {
    render(<MessageActions actions={[action(name, { title: "Café" }, { status: "not_wired" })]} />);
    const line = screen.getByText(NOT_WIRED);
    expect(line).toHaveClass("text-[var(--color-ink-soft)]");
    expect(
      screen.queryByText(/agendado|anotado|guardado|actualizado|borrado|revisad|consultada|listo/i),
    ).toBeNull();
  });

  it("dos stubs sin efecto en el mismo turno lo dicen una vez", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {}, { status: "not_wired" }, "a"),
          action("task.create_task", {}, { status: "not_wired" }, "b"),
        ]}
      />,
    );
    expect(screen.getAllByText(NOT_WIRED)).toHaveLength(1);
  });

  it("cuenta los recuerdos que encontró una búsqueda", () => {
    render(
      <MessageActions
        actions={[action("memory.search", { query: "x" }, { results: [{ id: "1" }, { id: "2" }] })]}
      />,
    );
    expect(screen.getByText("Memoria consultada: 2 recuerdos.")).toBeInTheDocument();
  });

  it("un recordatorio no promete avisar", () => {
    render(
      <MessageActions
        actions={[action("reminder.set", { text: "Llamar al dentista" }, { id: "r1" })]}
      />,
    );
    expect(screen.getByText("Recordatorio guardado: «Llamar al dentista».")).toBeInTheDocument();
    expect(screen.queryByText(/aviso|avisar/i)).toBeNull();
  });

  it("cae a una frase genérica para una acción desconocida", () => {
    render(<MessageActions actions={[action("tool.desconocida")]} />);
    expect(screen.getByText("Listo.")).toBeInTheDocument();
  });

  it("muestra el fallo (no un éxito inventado) cuando result trae error", () => {
    render(
      <MessageActions
        actions={[
          action(
            "calendar.create_event",
            { title: "Café" },
            { error: { code: "boom", message: "x" } },
          ),
        ]}
      />,
    );
    expect(screen.getByText("No se pudo agendar: «Café».")).toBeInTheDocument();
    expect(screen.queryByText(/^Agendado/)).not.toBeInTheDocument();
  });

  it("un cambio que espera confirmación no se cuenta como hecho", () => {
    const { container } = render(
      <MessageActions
        actions={[action("memory.delete", { id: "x" }, { status: "confirmation_required" })]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("un fallo de acción desconocida cae a la frase genérica de error", () => {
    render(
      <MessageActions actions={[action("tool.x", {}, { error: { code: "e", message: "m" } })]} />,
    );
    expect(screen.getByText("No se pudo completar la acción.")).toBeInTheDocument();
  });

  it("no renderiza nada si no hay acciones", () => {
    const { container } = render(<MessageActions actions={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("expone la lista con un nombre accesible", () => {
    render(<MessageActions actions={[action("memory.write")]} />);
    expect(screen.getByRole("list", { name: /acciones que hizo ynara/i })).toBeInTheDocument();
  });
});
