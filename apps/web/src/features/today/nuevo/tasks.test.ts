import type { Task } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { type HoyTask, inOrder, scheduledAt, splitTasks, whenOf } from "./tasks";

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
  it("lo importante primero, después lo vencido, lo de hoy por hora y lo sin fecha; lo hecho aparte", () => {
    const { today, later, done } = splitTasks(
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
    expect(today.map((h) => h.task.id)).toEqual(["importante", "vencido", "hoy 15", "sin fecha"]);
    expect(later.map((t) => t.id)).toEqual(["mañana"]);
    expect(done.map((t) => t.id)).toEqual(["hecho hoy"]);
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

  it("lo hecho hoy queda a mano para reabrirlo, tenga o no fecha; lo de otro día, no", () => {
    const { today, done } = splitTasks(
      [
        task("recién", { status: "done" }),
        task("temprano", { status: "done", completed_at: at(13, 8) }),
        task("después", { status: "done", completed_at: at(13, 9), scheduled_at: at(20) }),
        task("ayer", { status: "done", completed_at: at(12), scheduled_at: at(13) }),
        task("viejo", { status: "done" }),
      ],
      now,
      new Set(["recién"]),
    );
    expect(today.map((h) => h.task.id)).toEqual(["recién"]);
    expect(done.map((t) => t.id)).toEqual(["después", "temprano"]);
  });

  it("el orden puesto a mano manda sobre lo importante; los nuevos van al final", () => {
    const { today } = splitTasks(
      [
        task("nuevo", { priority: "alta" }),
        task("b", { position: 1, priority: "alta" }),
        task("a", { position: 0 }),
        task("c", { position: 2, scheduled_at: at(11) }),
      ],
      now,
    );
    expect(today.map((h) => h.task.id)).toEqual(["a", "b", "c", "nuevo"]);
  });

  it("`inOrder` deja los hechos al final y no pierde a los que no nombra", () => {
    const list = splitTasks(
      [task("a"), task("b"), task("c"), task("hecho", { status: "done" })],
      now,
      new Set(["hecho"]),
    ).today;
    const ids = (hs: HoyTask[]) => hs.map((h) => h.task.id);
    expect(ids(inOrder(list, ["b", "a"]))).toEqual(["b", "a", "c", "hecho"]);
  });

  it("sin fecha es hoy sin hora, ida y vuelta; otro día sin hora, a las 9", () => {
    const none = whenOf(task("x"), now);
    expect(none).toEqual({ day: new Date(2026, 11, 13), time: null });
    expect(scheduledAt(none, now)).toBeNull();
    const dated = whenOf(task("x", { scheduled_at: at(11, 15) }), now);
    expect(scheduledAt(dated, now)).toEqual(new Date(2026, 11, 11, 15, 0));
    expect(scheduledAt({ day: new Date(2026, 11, 14), time: null }, now)).toEqual(
      new Date(2026, 11, 14, 9, 0),
    );
    expect(scheduledAt({ day: new Date(2026, 11, 13), time: "18:00" }, now)).toEqual(
      new Date(2026, 11, 13, 18, 0),
    );
  });
});
