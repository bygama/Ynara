import type { Action } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { actionWrote, turnWrote } from "./turnEffects";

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
