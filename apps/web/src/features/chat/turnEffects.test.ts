import type { Action } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { actionWrote, countedSteps, touchedIds, touchedLaterById, turnWrote } from "./turnEffects";

function action(name: string, result: Action["result"], args: Action["arguments"] = {}): Action {
  return { id: name, name, arguments: args, result };
}

describe("actionWrote", () => {
  it.each<[string, Action["result"], boolean]>([
    ["calendar.create_event", { id: "e1", created: true }, true],
    ["calendar.update_event", { id: "e1", changed: true }, true],
    ["calendar.delete_event", { deleted: { id: "e1" } }, true],
    ["memory.add", { status: "ok" }, true],
    ["tool.desconocida", {}, true],
    // Ya existía, ya estaba así, solo miró, falló, sin efecto o esperando confirmación.
    ["calendar.create_event", { id: "e1", created: false }, false],
    ["calendar.update_event", { id: "e1", changed: false }, false],
    ["calendar.list_events", { events: [] }, false],
    ["calendar.create_event", { error: { code: "e", message: "m" } }, false],
    ["calendar.create_event", { status: "not_wired" }, false],
    ["calendar.delete_event", { status: "confirmation_required" }, false],
  ])("%s → %j escribió: %s", (name, result, expected) => {
    expect(actionWrote(action(name, result))).toBe(expected);
  });
});

describe("turnWrote", () => {
  it("sin acciones, lo dicen sus pasos terminados bien", () => {
    expect(turnWrote({ steps: [{ tool: "calendar.delete_event", status: "done" }] })).toBe(true);
    expect(turnWrote({ steps: [{ tool: "calendar.delete_event", status: "error" }] })).toBe(false);
    expect(turnWrote({ steps: [{ tool: "task.list_tasks", status: "done" }] })).toBe(false);
    expect(turnWrote({})).toBe(false);
  });

  it("con acciones, ganan ellas: un borrado que esperó confirmación no escribió", () => {
    expect(
      turnWrote({
        steps: [{ tool: "calendar.delete_event", status: "done" }],
        actions: [action("calendar.delete_event", { status: "confirmation_required" })],
      }),
    ).toBe(false);
  });
});

describe("countedSteps", () => {
  const done = (tool: string) => ({ tool, status: "done" as const });
  const stopped = action("calendar.create_event", {
    status: "confirmation_required",
    created: false,
  });

  it("un alta frenada no cuenta, y la que se hizo después sí", () => {
    const steps = [done("calendar.create_event"), done("calendar.create_event")];
    const created = action("calendar.create_event", { id: "e1", created: true });
    expect(countedSteps({ steps, actions: [stopped, created] })).toEqual([steps[1]]);
  });

  it("en una respuesta detenida, sin acciones, un alta frenada no cuenta ni escribió", () => {
    const steps = [
      { tool: "calendar.create_event", status: "no_effect" as const },
      done("calendar.list_events"),
    ];
    expect(countedSteps({ steps })).toEqual([steps[1]]);
    expect(turnWrote({ steps })).toBe(false);
  });

  it("quedan las que miran, las que fallaron y las que no traen su acción", () => {
    const steps = [
      done("calendar.list_events"),
      { tool: "reminder.set", status: "error" as const },
      done("task.create_task"),
    ];
    const actions = [
      action("calendar.list_events", { events: [] }),
      action("reminder.set", { error: { code: "e", message: "m" } }),
    ];
    expect(countedSteps({ steps, actions })).toEqual(steps);
    expect(countedSteps({ steps })).toEqual(steps);
    expect(countedSteps({ actions })).toBeUndefined();
  });
});

describe("touchedIds", () => {
  it("junta el id pedido, el devuelto y el de lo borrado", () => {
    expect(
      touchedIds(action("calendar.update_event", { id: "e1", changed: true }, { event_id: "e1" })),
    ).toEqual(["e1", "e1"]);
    expect(
      touchedIds(action("calendar.delete_event", { deleted: { id: "e2" } }, { event_id: "e2" })),
    ).toEqual(["e2", "e2"]);
    expect(touchedIds(action("reminder.cancel", { deleted: { id: "r1" } }))).toEqual(["r1"]);
  });

  it("lo que no cambió nada no toca ningún id", () => {
    expect(
      touchedIds(
        action("calendar.delete_event", { status: "confirmation_required" }, { event_id: "e1" }),
      ),
    ).toEqual([]);
    expect(
      touchedIds(
        action("calendar.update_event", { error: { code: "not_found" } }, { event_id: "e1" }),
      ),
    ).toEqual([]);
  });
});

describe("touchedLaterById", () => {
  it("cada respuesta ve solo lo que tocaron las de después", () => {
    const byId = touchedLaterById([
      { id: "a1", actions: [action("calendar.create_event", { id: "e1", created: true })] },
      { id: "u2" },
      { id: "a2", actions: [action("calendar.delete_event", { deleted: { id: "e1" } })] },
    ]);
    expect([...(byId.get("a1") ?? [])]).toEqual(["e1"]);
    expect([...(byId.get("a2") ?? [])]).toEqual([]);
    expect(byId.has("u2")).toBe(false);
  });
});
