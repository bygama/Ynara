import { describe, expect, it } from "vitest";

import {
  AUTO_MODE,
  CHAT_TEXT_MAX_LENGTH,
  ChatMessageSchema,
  ChatRequestSchema,
  ChatResponseSchema,
  CONTINUE_AFTER_MAX_LENGTH,
  DROP_LAST_TURNS_MAX,
  MemoryRefSchema,
  SessionSchema,
  StreamDoneSchema,
  StreamReasoningSchema,
  StreamStepSchema,
} from "./chat";
import { CHAT_ERROR_FALLBACK, chatErrorCopy } from "./chat-copy";

describe("ChatRequestSchema", () => {
  it("acepta un request minimo valido", () => {
    const parsed = ChatRequestSchema.parse({
      text: "hola",
      mode: "productividad",
    });
    expect(parsed.session_id).toBeUndefined();
  });

  it("acepta session_id null (sesion nueva) y un UUID valido", () => {
    expect(ChatRequestSchema.safeParse({ text: "x", mode: "vida", session_id: null }).success).toBe(
      true,
    );
    expect(
      ChatRequestSchema.safeParse({
        text: "x",
        mode: "vida",
        session_id: "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      }).success,
    ).toBe(true);
  });

  it("rechaza texto vacio", () => {
    expect(ChatRequestSchema.safeParse({ text: "", mode: "vida" }).success).toBe(false);
  });

  it("rechaza texto que excede el limite", () => {
    const text = "a".repeat(CHAT_TEXT_MAX_LENGTH + 1);
    expect(ChatRequestSchema.safeParse({ text, mode: "vida" }).success).toBe(false);
  });

  it("rechaza un modo invalido", () => {
    expect(ChatRequestSchema.safeParse({ text: "hola", mode: "inexistente" }).success).toBe(false);
  });

  it('acepta mode "auto" (el backend elige el modo, ADR-035)', () => {
    const parsed = ChatRequestSchema.parse({ text: "hola", mode: AUTO_MODE });
    expect(parsed.mode).toBe("auto");
  });

  it("acepta drop_last_turns entre 0 y el tope", () => {
    for (const n of [0, 1, DROP_LAST_TURNS_MAX]) {
      expect(
        ChatRequestSchema.safeParse({ text: "x", mode: "vida", drop_last_turns: n }).success,
      ).toBe(true);
    }
  });

  it("rechaza drop_last_turns negativo, sobre el tope o no entero", () => {
    for (const n of [-1, DROP_LAST_TURNS_MAX + 1, 1.5]) {
      expect(
        ChatRequestSchema.safeParse({ text: "x", mode: "vida", drop_last_turns: n }).success,
      ).toBe(false);
    }
  });

  it("acepta new_session_id solo sin session_id", () => {
    const base = { text: "x", mode: "auto" } as const;
    const id = "3f2b8c1e-7a4d-4e9b-9c55-0d6f1a2b3c4d";
    const accepts = (extra: object) => ChatRequestSchema.safeParse({ ...base, ...extra }).success;
    expect(accepts({ new_session_id: id })).toBe(true);
    expect(accepts({ new_session_id: id, session_id: null, replace_stopped: true })).toBe(true);
    expect(accepts({ new_session_id: null, session_id: id })).toBe(true);
    expect(accepts({ new_session_id: id, session_id: id })).toBe(false);
    expect(accepts({ new_session_id: "charla-1" })).toBe(false);
  });

  it("acepta replace_stopped solo, no junto con drop_last_turns", () => {
    const base = { text: "x", mode: "vida" } as const;
    expect(ChatRequestSchema.safeParse({ ...base, replace_stopped: true }).success).toBe(true);
    expect(
      ChatRequestSchema.safeParse({ ...base, replace_stopped: true, drop_last_turns: 0 }).success,
    ).toBe(true);
    expect(
      ChatRequestSchema.safeParse({ ...base, replace_stopped: true, drop_last_turns: 1 }).success,
    ).toBe(false);
  });

  it("acepta la instrucción de un botón aparte del texto (#633)", () => {
    const base = { text: "¿qué es una derivada?", mode: "vida" } as const;
    expect(ChatRequestSchema.safeParse({ ...base, instruction: "shorter" }).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, instruction: "longer" }).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, instruction: "Respondé corto" }).success).toBe(
      false,
    );
  });

  it("pide continue_after con continue, y solo con continue", () => {
    const base = { text: "Seguí", mode: "vida" } as const;
    const parsed = ChatRequestSchema.parse({
      ...base,
      instruction: "continue",
      continue_after: "  mide cuánto cambia ",
    });
    expect(parsed.continue_after).toBe("mide cuánto cambia");
    expect(ChatRequestSchema.safeParse({ ...base, instruction: "continue" }).success).toBe(false);
    expect(
      ChatRequestSchema.safeParse({ ...base, instruction: "continue", continue_after: "  " })
        .success,
    ).toBe(false);
    expect(
      ChatRequestSchema.safeParse({
        ...base,
        instruction: "continue",
        continue_after: "x".repeat(CONTINUE_AFTER_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      ChatRequestSchema.safeParse({ ...base, instruction: "shorter", continue_after: "algo" })
        .success,
    ).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, continue_after: "algo" }).success).toBe(false);
    expect(
      ChatRequestSchema.safeParse({
        ...base,
        instruction: "continue",
        continue_after: "algo",
        drop_last_turns: 2,
      }).success,
    ).toBe(false);
    expect(
      ChatRequestSchema.safeParse({
        ...base,
        instruction: "continue",
        continue_after: "algo",
        drop_last_turns: 1,
      }).success,
    ).toBe(true);
  });

  it("acepta null como ausente, igual que Pydantic", () => {
    const base = { text: "hola", mode: "vida" } as const;
    expect(ChatRequestSchema.safeParse({ ...base, instruction: null }).success).toBe(true);
    expect(
      ChatRequestSchema.safeParse({ ...base, instruction: null, continue_after: null }).success,
    ).toBe(true);
    expect(
      ChatRequestSchema.safeParse({ ...base, instruction: "continue", continue_after: null })
        .success,
    ).toBe(false);
  });
});

describe("ChatMessageSchema", () => {
  it("acepta content null (assistant que solo emite tool_calls)", () => {
    const parsed = ChatMessageSchema.parse({ role: "assistant", content: null });
    expect(parsed.content).toBeNull();
  });

  it("acepta content ausente", () => {
    const parsed = ChatMessageSchema.parse({ role: "user" });
    expect(parsed.content).toBeUndefined();
  });

  it("acepta tool_call_id y name nulos (mirror de str | None)", () => {
    const parsed = ChatMessageSchema.parse({
      role: "tool",
      content: "resultado",
      tool_call_id: null,
      name: null,
    });
    expect(parsed.tool_call_id).toBeNull();
    expect(parsed.name).toBeNull();
  });

  it("rechaza un role invalido", () => {
    expect(ChatMessageSchema.safeParse({ role: "robot" }).success).toBe(false);
  });
});

describe("ChatResponseSchema", () => {
  it("lee el modo que respondió", () => {
    const parsed = ChatResponseSchema.parse({
      text: "ok",
      session_id: "sess-1",
      finish_reason: "stop",
      mode: "estudio",
    });
    expect(parsed.mode).toBe("estudio");
  });

  it("acepta una respuesta sin mode (backend anterior)", () => {
    const parsed = ChatResponseSchema.parse({
      text: "ok",
      session_id: "sess-1",
      finish_reason: "stop",
    });
    expect(parsed.mode).toBeUndefined();
  });

  it('rechaza mode "auto" en la respuesta: siempre es el modo que respondió', () => {
    const result = ChatResponseSchema.safeParse({
      text: "ok",
      session_id: "sess-1",
      finish_reason: "stop",
      mode: "auto",
    });
    expect(result.success).toBe(false);
  });

  it("default de actions a [] cuando falta", () => {
    const parsed = ChatResponseSchema.parse({
      text: "respuesta",
      session_id: "sess-1",
      finish_reason: "stop",
    });
    expect(parsed.actions).toEqual([]);
  });

  it("valida actions con result", () => {
    const parsed = ChatResponseSchema.parse({
      text: "ok",
      session_id: "sess-1",
      finish_reason: "stop",
      actions: [{ id: "a1", name: "reminder.create", arguments: {}, result: {} }],
    });
    expect(parsed.actions).toHaveLength(1);
  });

  it("acepta finish_reason null (router no lo seteó)", () => {
    const parsed = ChatResponseSchema.parse({
      text: "ok",
      session_id: "sess-1",
      finish_reason: null,
    });
    expect(parsed.finish_reason).toBeNull();
  });

  it("rechaza si falta finish_reason (es required-pero-nullable)", () => {
    const result = ChatResponseSchema.safeParse({
      text: "ok",
      session_id: "sess-1",
    });
    expect(result.success).toBe(false);
  });
});

describe("SessionSchema", () => {
  it("acepta ended_at null (sesion abierta)", () => {
    const parsed = SessionSchema.parse({
      id: "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      user_id: "0193ffff-bbbb-cccc-dddd-eeeeeeeeeeee",
      mode: "estudio",
      started_at: "2026-05-30T12:00:00Z",
      ended_at: null,
      created_at: "2026-05-30T12:00:00Z",
      updated_at: "2026-05-30T12:00:00Z",
    });
    expect(parsed.ended_at).toBeNull();
  });

  it("rechaza si falta ended_at (es required-pero-nullable)", () => {
    const result = SessionSchema.safeParse({
      id: "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      user_id: "0193ffff-bbbb-cccc-dddd-eeeeeeeeeeee",
      mode: "estudio",
      started_at: "2026-05-30T12:00:00Z",
      created_at: "2026-05-30T12:00:00Z",
      updated_at: "2026-05-30T12:00:00Z",
    });
    expect(result.success).toBe(false);
  });
});

describe("StreamStepSchema", () => {
  it("acepta el nombre de la tool y su estado", () => {
    const step = StreamStepSchema.parse({ tool: "calendar.create_event", status: "running" });
    expect(step).toEqual({ tool: "calendar.create_event", status: "running" });
    const stopped = { tool: "calendar.create_event", status: "no_effect" };
    expect(StreamStepSchema.parse(stopped)).toEqual(stopped);
  });

  it("rechaza un estado desconocido", () => {
    const parsed = StreamStepSchema.safeParse({ tool: "task.create_task", status: "paused" });
    expect(parsed.success).toBe(false);
  });
});

describe("StreamReasoningSchema", () => {
  it("acepta un delta string", () => {
    expect(StreamReasoningSchema.parse({ delta: "pensando" }).delta).toBe("pensando");
  });

  it("rechaza si falta delta", () => {
    expect(StreamReasoningSchema.safeParse({}).success).toBe(false);
  });
});

describe("chatErrorCopy", () => {
  it("mapea un error user-facing a su copy", () => {
    expect(chatErrorCopy("LlmTimeoutError")).toBe("Me colgué un segundo, ¿lo reintentás?");
  });

  it("cae al generico para errores internos", () => {
    expect(chatErrorCopy("ModelNotServedError")).toBe(CHAT_ERROR_FALLBACK);
    expect(chatErrorCopy("ToolParsingError")).toBe(CHAT_ERROR_FALLBACK);
  });

  it("cae al generico para los codigos que el chat manda de verdad", () => {
    // El evento SSE `error` del backend y el fallo de parseo del cliente.
    expect(chatErrorCopy("stream_error")).toBe(CHAT_ERROR_FALLBACK);
    expect(chatErrorCopy("stream_parse_error")).toBe(CHAT_ERROR_FALLBACK);
  });

  it("cae al generico para null/undefined/desconocido", () => {
    expect(chatErrorCopy(null)).toBe(CHAT_ERROR_FALLBACK);
    expect(chatErrorCopy(undefined)).toBe(CHAT_ERROR_FALLBACK);
    expect(chatErrorCopy("Inventado")).toBe(CHAT_ERROR_FALLBACK);
  });
});

describe("StreamDoneSchema y los recuerdos a mano", () => {
  const done = { session_id: "s", actions: [], finish_reason: "stop", mode: "vida" as const };

  it("lee memory_refs (solo capa y referencia)", () => {
    const refs = [
      { layer: "semantic" as const, ref: "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
      { layer: "procedural" as const, ref: "tono" },
    ];
    expect(StreamDoneSchema.parse({ ...done, memory_refs: refs }).memory_refs).toEqual(refs);
  });

  it("tolera un done de un backend anterior sin memory_refs", () => {
    expect(StreamDoneSchema.parse(done).memory_refs).toEqual([]);
  });

  it("rechaza una capa que no existe", () => {
    expect(() => MemoryRefSchema.parse({ layer: "otra", ref: "x" })).toThrow();
  });

  it("no guarda el texto del recuerdo aunque venga", () => {
    const parsed = MemoryRefSchema.parse({ layer: "semantic", ref: "x", content: "privado" });
    expect(parsed).toEqual({ layer: "semantic", ref: "x" });
  });
});
