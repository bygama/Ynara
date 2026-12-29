import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { qk } from "@ynara/core/query-keys";
import type { Action } from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "./store";
import { MEMORY_SETTLE_MS, useRefreshAfterTurns } from "./turnRefresh";

function Mounted() {
  useRefreshAfterTurns();
  return null;
}

const action = (name: string, result: Action["result"] = { id: "x" }): Action => ({
  id: name,
  name,
  arguments: {},
  result,
});

/** Lo que muestran la agenda, Hoy y Memoria, ya cargado. */
const SEEN = {
  agenda: ["agenda", "events", { from: "a", to: "b" }],
  tareas: qk.today.tasks(),
  sugerencias: qk.today.suggestions(),
  resumen: qk.today.recap(),
  recordatorios: qk.reminders.all(),
  memoria: qk.memory.all(),
  referencias: ["memory", "refs", "r1"],
} as const;

let client: QueryClient;
const stale = () =>
  Object.entries(SEEN)
    .filter(([, key]) => client.getQueryState(key)?.isInvalidated)
    .map(([name]) => name);

/** Un turno que cierra con esas acciones, sin ninguna pantalla de chat montada. */
function turn(actions: Action[]) {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  const question = chat.appendUserMessage(id, "hola");
  const answer = chat.startAssistantStream(id, question);
  chat.appendStreamDelta(id, answer, "Listo.");
  return () => act(() => chat.finishAssistantStream(id, answer, { actions, finishReason: "stop" }));
}

beforeEach(() => {
  useChatStore.getState().reset();
  client = new QueryClient();
  for (const key of Object.values(SEEN)) client.setQueryData(key, []);
});
afterEach(() => vi.useRealTimers());

function mount() {
  return render(
    <QueryClientProvider client={client}>
      <Mounted />
    </QueryClientProvider>,
  );
}

describe("al cerrar un turno, refrescar lo que cambió", () => {
  it.each<[string, string[]]>([
    ["calendar.create_event", ["agenda", "sugerencias", "resumen"]],
    ["task.complete_task", ["tareas", "sugerencias", "resumen"]],
    ["reminder.set", ["recordatorios"]],
    ["memory.update", ["memoria", "referencias"]],
  ])("%s refresca %j y nada más", (name, expected) => {
    mount();
    const finish = turn([action(name)]);
    // Mientras responde, nada.
    expect(stale()).toEqual([]);
    finish();
    expect(stale()).toEqual(expected);
  });

  it.each<[string, Action]>([
    ["solo miró", action("calendar.list_events", { events: [] })],
    ["falló", action("task.create_task", { error: { code: "e", message: "m" } })],
    ["ya existía", action("calendar.create_event", { id: "x", created: false })],
  ])("si %s, no refresca nada", (_, done) => {
    mount();
    turn([done])();
    expect(stale()).toEqual([]);
  });

  it("un turno que se cae después de agendar también refresca", () => {
    mount();
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const answer = chat.startAssistantStream(id, chat.appendUserMessage(id, "hola"));
    chat.setStreamStep(id, answer, { tool: "calendar.create_event", status: "running" });
    chat.setStreamStep(id, answer, { tool: "calendar.create_event", status: "done" });
    act(() => chat.failAssistantStream(id, answer, "network"));
    expect(stale()).toContain("agenda");
  });

  it("la memoria se guarda después del turno: se vuelve a pedir una vez más", () => {
    vi.useFakeTimers();
    mount();
    turn([action("memory.add", { status: "ok" })])();
    client.setQueryData(SEEN.memoria, []);
    expect(stale()).not.toContain("memoria");
    act(() => vi.advanceTimersByTime(MEMORY_SETTLE_MS));
    expect(stale()).toContain("memoria");
  });

  it("volver a leer las charlas guardadas no refresca nada", () => {
    turn([action("calendar.create_event")])();
    const { messages } = useChatStore.getState();
    useChatStore.setState({ messages: {} });
    mount();
    act(() => useChatStore.setState({ messages }));
    expect(stale()).toEqual([]);
  });
});
