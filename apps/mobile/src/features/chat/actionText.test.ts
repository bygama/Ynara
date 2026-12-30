import type { Action } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { describeAction } from "./actionText";

function action(name: string, args: Action["arguments"], result: Action["result"]): Action {
  return { id: "a1", name, arguments: args, result };
}

describe("describeAction", () => {
  it.each([
    [
      "calendar.create_event",
      { title: "turno dentista" },
      { title: "Dentista" },
      "Ya estaba en tu agenda",
      "Dentista",
    ],
    [
      "reminder.set",
      { text: "vitamina e" },
      { text: "Tomar vitamina E" },
      "Ya estaba guardado el recordatorio",
      "Tomar vitamina E",
    ],
    [
      "task.create_task",
      { title: "Pagar la luz" },
      {},
      "Ya estaba en tus pendientes",
      "Pagar la luz",
    ],
  ])("%s que ya existía no dice que se creó y cita la que está", (name, args, row, label, detail) => {
    const said = describeAction(action(name, args, { id: "x", created: false, ...row }));
    expect(said).toEqual({ label, detail, memory: false });
  });

  it("lo que se creó se dice como hecho", () => {
    expect(
      describeAction(action("calendar.create_event", { title: "Dentista" }, { created: true })),
    ).toEqual({ label: "Evento agendado", detail: "Dentista", memory: false });
    expect(
      describeAction(action("reminder.set", { text: "Tomar agua" }, { created: true })),
    ).toEqual({ label: "Recordatorio", detail: "Tomar agua", memory: false });
  });

  it("un alta frenada no tiene card", () => {
    const stopped = { status: "confirmation_required", created: false };
    expect(describeAction(action("reminder.set", { text: "Tomar agua" }, stopped))).toBeNull();
  });
});
