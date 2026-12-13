import type { Task } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { scheduleFor, splitTasks, whenOf } from "./tasks";

const now = new Date(2026, 11, 13, 10, 0);
const at = (d: number, h = 9) => new Date(2026, 11, d, h, 0).toISOString();

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    status: "pending",
    scheduled_at: null,
    duration_min: null,
    mode: null,
    priority: "normal",
    ...extra,
  };
}

describe("los pendientes de Hoy", () => {
  it("lo importante primero, después lo vencido, lo de hoy por hora y lo sin fecha; lo hecho al final", () => {
    const { today, later } = splitTasks(
      [
        task("sin fecha"),
        task("hoy 15", { scheduled_at: at(13, 15) }),
        task("vencido", { scheduled_at: at(11) }),
        task("importante", { priority: "alta", scheduled_at: at(13, 18) }),
        task("hecho hoy", { status: "done", scheduled_at: at(13, 8) }),
        task("mañana", { scheduled_at: at(14) }),
      ],
      now,
    );
    expect(today.map((h) => h.task.id)).toEqual([
      "importante",
      "vencido",
      "hoy 15",
      "sin fecha",
      "hecho hoy",
    ]);
    expect(later.map((t) => t.id)).toEqual(["mañana"]);
  });

  it("la línea chica: lo importante, desde cuándo está vencido, la hora de hoy", () => {
    const { today } = splitTasks(
      [
        task("a", { priority: "alta", scheduled_at: at(13, 15) }),
        task("b", { scheduled_at: at(12) }),
      ],
      now,
    );
    expect(today.map((h) => h.meta)).toEqual(["Lo importante · 15:00", "Pendiente desde ayer"]);
    expect(today[1]?.overdue).toBe(true);
  });

  it("lo hecho sin fecha solo se ve si se cerró en esta visita; lo hecho de otro día, no", () => {
    const tasks = [
      task("viejo", { status: "done" }),
      task("recién", { status: "done" }),
      task("ayer", { status: "done", scheduled_at: at(12) }),
    ];
    expect(splitTasks(tasks, now, new Set(["recién"])).today.map((h) => h.task.id)).toEqual([
      "recién",
    ]);
  });

  it("pasar a otro día: mañana y la semana que viene a las 9; hoy conserva la hora", () => {
    const t = task("x", { scheduled_at: at(11, 15) });
    expect(whenOf(t, now)).toBe("hoy");
    expect(scheduleFor("manana", t, now)).toEqual(new Date(2026, 11, 14, 9, 0));
    expect(scheduleFor("semana", t, now)).toEqual(new Date(2026, 11, 20, 9, 0));
    expect(scheduleFor("hoy", t, now)).toEqual(new Date(2026, 11, 13, 15, 0));
    expect(scheduleFor("hoy", task("sin"), now)).toBeNull();
    expect(whenOf(task("y", { scheduled_at: at(14) }), now)).toBe("manana");
    expect(whenOf(task("z", { scheduled_at: at(16) }), now)).toBeNull();
  });
});
