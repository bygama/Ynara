import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneChatHistory } from "./persistence";
import { createChatStore } from "./store";
import { savedTextAfterRefusal, stepRow, stepsSummary, stepVerb } from "./turnActivity";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe("stepVerb", () => {
  it("dice qué hace Ynara con cada tool del catálogo", () => {
    expect(stepVerb("calendar.create_event")).toBe("Agendando");
    expect(stepVerb("calendar.list_events")).toBe("Mirando tu agenda");
    expect(stepVerb("task.create_task")).toBe("Anotando");
    expect(stepVerb("task.list_tasks")).toBe("Mirando tus pendientes");
    expect(stepVerb("reminder.set")).toBe("Programando el recordatorio");
    expect(stepVerb("reminder.list")).toBe("Mirando tus recordatorios");
    expect(stepVerb("calendar.update_event")).toBe("Cambiando el evento");
    expect(stepVerb("calendar.delete_event")).toBe("Borrando");
    expect(stepVerb("task.complete_task")).toBe("Tachando");
    expect(stepVerb("task.delete_task")).toBe("Borrando");
    expect(stepVerb("reminder.update")).toBe("Cambiando el recordatorio");
    expect(stepVerb("reminder.cancel")).toBe("Cancelando");
    expect(stepVerb("memory.add")).toBe("Guardando");
    expect(stepVerb("memory.update")).toBe("Guardando");
    expect(stepVerb("memory.search")).toBe("Recordando");
    expect(stepVerb("memory.delete")).toBe("Olvidando");
    expect(stepVerb("mode.switch")).toBe("Cambiando de modo");
  });

  it("una tool que no conoce, o un nombre del prototipo, no tiene verbo", () => {
    expect(stepVerb("weather.get")).toBeNull();
    expect(stepVerb("toString")).toBeNull();
  });
});

describe("savedTextAfterRefusal", () => {
  it("saca el parcial rechazado y deja el texto de antes de la tool y el final", () => {
    const shown = "Dale, lo agendo\n\nNo puedo segu\n\nListo, ya quedó.";
    expect(savedTextAfterRefusal(shown, "Dale, lo agendo".length, "Listo, ya quedó.")).toBe(
      "Dale, lo agendo\n\nListo, ya quedó.",
    );
  });

  it("sin tools ni texto previo queda solo el final", () => {
    expect(savedTextAfterRefusal("No puedo\n\nNo pude responder.", 0, "No pude responder.")).toBe(
      "No pude responder.",
    );
    expect(savedTextAfterRefusal("No pude responder.", 0, "No pude responder.")).toBe(
      "No pude responder.",
    );
  });

  it("si lo mostrado no tiene la forma del stream en vivo, lo deja como está", () => {
    expect(savedTextAfterRefusal("Hola, ¿cómo andás?", 0, "andás?")).toBe("Hola, ¿cómo andás?");
    expect(savedTextAfterRefusal("Hola", 0, "")).toBe("Hola");
  });
});

describe("lo que hace Ynara en el turno (store)", () => {
  let store: ReturnType<typeof createChatStore>;
  let sessionId: string;
  let assistantId: string;
  const activity = () =>
    store.getState().messages[sessionId]?.find((m) => m.id === assistantId)?.activity;
  const message = () => store.getState().messages[sessionId]?.find((m) => m.id === assistantId);

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    store = createChatStore(memoryStorage());
    sessionId = store.getState().createSession("productividad");
    const userId = store.getState().appendUserMessage(sessionId, "agendame tomar agua");
    assistantId = store.getState().startAssistantStream(sessionId, userId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("piensa al arrancar, corre la tool, vuelve a razonar y escribe", () => {
    const s = store.getState();
    expect(activity()).toEqual({ kind: "thinking" });
    s.appendStreamDelta(sessionId, assistantId, "Dale");
    expect(activity()).toEqual({ kind: "writing" });
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    expect(activity()).toEqual({ kind: "step", tool: "calendar.create_event", at: 1_000 });
    // Terminada, queda marcada: la cabecera sostiene su verbo un momento.
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "done" });
    expect(activity()).toEqual({
      kind: "step",
      tool: "calendar.create_event",
      at: 1_000,
      done: true,
    });
    s.appendReasoningDelta(sessionId, assistantId, "listo");
    expect(activity()).toEqual({ kind: "reasoning" });
    s.appendStreamDelta(sessionId, assistantId, "\n\nListo.");
    expect(activity()).toEqual({ kind: "writing" });
    s.finishAssistantStream(sessionId, assistantId, { finishReason: "stop" });
    expect(activity()).toBeUndefined();
  });

  it.each([
    "error",
    "no_effect",
  ] as const)("una tool que termina en %s vuelve a pensar, sin sostener su verbo", (status) => {
    const s = store.getState();
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status });
    expect(activity()).toEqual({ kind: "thinking" });
    expect(message()?.steps).toEqual([{ tool: "calendar.create_event", status }]);
  });

  it("el separador de un tramo, solo espacio, todavía no es escribir", () => {
    const s = store.getState();
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    s.appendStreamDelta(sessionId, assistantId, "\n\n");
    expect(activity()?.kind).toBe("step");
    expect(message()?.text).toBe("\n\n");
    s.appendStreamDelta(sessionId, assistantId, "Listo.");
    expect(activity()).toEqual({ kind: "writing" });
  });

  it("separa el razonamiento de cada vuelta con una línea en blanco", () => {
    const s = store.getState();
    s.appendReasoningDelta(sessionId, assistantId, "Hay que ");
    s.appendReasoningDelta(sessionId, assistantId, "agendar.");
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "done" });
    s.appendReasoningDelta(sessionId, assistantId, "Quedó.");
    expect(message()?.reasoning).toBe("Hay que agendar.\n\nQuedó.");
  });

  it("un rechazo deja el texto que guardó el backend", () => {
    const s = store.getState();
    s.appendStreamDelta(sessionId, assistantId, "parcial\n\nNo pude.");
    s.finishAssistantStream(sessionId, assistantId, {
      finishReason: "content_filter",
      text: "No pude.",
    });
    expect(message()?.text).toBe("No pude.");
    expect(message()?.status).toBe("done");
  });

  it("un discard saca el texto previo a la tool y vuelve a pensar (ADR-040)", () => {
    const s = store.getState();
    s.appendStreamDelta(sessionId, assistantId, "Sin hora, va a las 9.");
    s.discardStreamText(sessionId, assistantId);
    expect(message()?.text).toBe("");
    expect(activity()).toEqual({ kind: "thinking" });
    s.setStreamStep(sessionId, assistantId, { tool: "task.create_task", status: "running" });
    s.setStreamStep(sessionId, assistantId, { tool: "task.create_task", status: "done" });
    s.appendStreamDelta(sessionId, assistantId, "Listo, te la dejé a las 9.");
    expect(message()?.text).toBe("Listo, te la dejé a las 9.");
    expect(message()?.steps).toEqual([{ tool: "task.create_task", status: "done" }]);
  });

  it("un discard con el stream cerrado no toca el texto", () => {
    const s = store.getState();
    s.appendStreamDelta(sessionId, assistantId, "Hola");
    s.cancelAssistantStream(sessionId, assistantId);
    s.discardStreamText(sessionId, assistantId);
    expect(message()?.text).toBe("Hola");
    expect(activity()).toBeUndefined();
  });

  it("un step que llega con el stream cerrado no revive la cabecera", () => {
    const s = store.getState();
    s.appendStreamDelta(sessionId, assistantId, "Hola");
    s.cancelAssistantStream(sessionId, assistantId);
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    expect(activity()).toBeUndefined();
  });

  it("no se persiste", () => {
    const { messages } = pruneChatHistory(store.getState().sessions, store.getState().messages);
    expect(messages[sessionId]?.find((m) => m.id === assistantId)?.activity).toBeUndefined();
  });
});

describe("el registro del turno", () => {
  it("suma en pasado lo que hizo y cuenta lo que falló al final", () => {
    expect(
      stepsSummary([
        { tool: "calendar.list_events", status: "done" },
        { tool: "calendar.create_event", status: "done" },
        { tool: "calendar.create_event", status: "done" },
        { tool: "memory.add", status: "error" },
      ]),
    ).toEqual(["Agendó 2", "1 falló"]);
    expect(stepRow({ tool: "memory.add", status: "error" })).toBe("No pudo guardar el recuerdo");
    expect(stepRow({ tool: "otra.cosa", status: "done" })).toBe("Hizo un paso");
    expect(stepsSummary([{ tool: "otra.cosa", status: "done" }])).toEqual([]);
  });

  it("borrar una tarea se cuenta como borrar un evento", () => {
    expect(stepRow({ tool: "task.delete_task", status: "done" })).toBe("Borró una tarea");
    expect(stepRow({ tool: "task.delete_task", status: "error" })).toBe("No pudo borrar la tarea");
    expect(
      stepsSummary([
        { tool: "calendar.delete_event", status: "done" },
        { tool: "task.delete_task", status: "done" },
      ]),
    ).toEqual(["Borró 2"]);
  });

  it("un paso que seguía corriendo no se cuenta ni se da por hecho", () => {
    const running = { tool: "calendar.create_event", status: "running" } as const;
    expect(stepsSummary([running, { tool: "reminder.set", status: "error" }])).toEqual(["1 falló"]);
    expect(stepRow(running)).toBe("Agendó un evento, sin confirmar");
  });

  it("un paso sin efecto no se cuenta como hecho ni como falla", () => {
    const stopped = { tool: "calendar.create_event", status: "no_effect" } as const;
    expect(stepsSummary([stopped])).toEqual([]);
    expect(stepRow(stopped)).toBe("No cambió nada");
  });

  it("el store guarda los pasos y el tiempo sin escribir, y los dos sobreviven a la recarga", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const store = createChatStore(memoryStorage());
    const sessionId = store.getState().createSession("productividad");
    const userId = store.getState().appendUserMessage(sessionId, "agendame tomar agua");
    const assistantId = store.getState().startAssistantStream(sessionId, userId);
    const s = store.getState();

    now.mockReturnValue(1_500); // la espera hasta el primer evento no cuenta
    s.appendReasoningDelta(sessionId, assistantId, "Veamos la agenda");
    now.mockReturnValue(2_300); // razonó 800 ms
    s.appendStreamDelta(sessionId, assistantId, "Dale, lo agendo.");
    now.mockReturnValue(3_000); // escribió 700 ms: no cuenta
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "running" });
    now.mockReturnValue(3_400);
    s.setStreamStep(sessionId, assistantId, { tool: "calendar.create_event", status: "done" });
    now.mockReturnValue(3_600); // tool y pensar: 600 ms
    s.appendStreamDelta(sessionId, assistantId, " Listo.");
    now.mockReturnValue(5_000);
    s.finishAssistantStream(sessionId, assistantId, { finishReason: "stop" });

    const live = store.getState().messages[sessionId]?.find((m) => m.id === assistantId);
    expect(live?.steps).toEqual([{ tool: "calendar.create_event", status: "done" }]);
    expect(live?.workMs).toBe(1_400);
    expect(live?.workFrom).toBeUndefined();

    const { messages } = pruneChatHistory(store.getState().sessions, store.getState().messages);
    const saved = messages[sessionId]?.find((m) => m.id === assistantId);
    expect(saved?.steps).toEqual(live?.steps);
    expect(saved?.workMs).toBe(1_400);
    vi.restoreAllMocks();
  });

  it("una respuesta directa, por lenta que llegue, no suma trabajo", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const store = createChatStore(memoryStorage());
    const sessionId = store.getState().createSession("vida");
    const userId = store.getState().appendUserMessage(sessionId, "hola");
    const assistantId = store.getState().startAssistantStream(sessionId, userId);
    now.mockReturnValue(4_000); // tres segundos hasta el primer token
    store.getState().appendStreamDelta(sessionId, assistantId, "¡Hola!");
    store.getState().finishAssistantStream(sessionId, assistantId, { finishReason: "stop" });

    const message = store.getState().messages[sessionId]?.find((m) => m.id === assistantId);
    expect(message?.workMs).toBe(0);
    vi.restoreAllMocks();
  });
});
