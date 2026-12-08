import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBackendSessionStore } from "../backendSessions";
import { useChatStore } from "../store";
import type { ChatStreamOutcome } from "../useChatStream";
import type { UseVoice, VoiceState } from "../useVoice";
import { ChatScreen, CONTINUE_TEXT } from "./ChatScreen";

/**
 * El cableado de la voz en la pantalla de chat: qué pasa con una toma cuando
 * el envío no puede salir, qué se lee y qué se deshabilita durante la toma. La
 * máquina de la voz y el stream se mockean (tienen sus propios tests).
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));

// La lista real, pero guardando su `onRetry`: así se puede probar el guard de
// ChatScreen aunque el botón esté deshabilitado.
const listMock = vi.hoisted(() => ({ onRetry: null as ((id: string) => void) | null }));
vi.mock("./MessageList", async (importOriginal) => {
  const real = await importOriginal<typeof import("./MessageList")>();
  return {
    ...real,
    MessageList: (props: Parameters<typeof real.MessageList>[0]) => {
      listMock.onRetry = props.onRetry;
      return real.MessageList(props);
    },
  };
});

type VoiceOptions = { onTranscript: (text: string) => Promise<string | null> };
const voiceMock = vi.hoisted(() => ({
  options: null as VoiceOptions | null,
  state: { kind: "idle" } as VoiceState,
  dismiss: vi.fn(),
}));
vi.mock("../useVoice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useVoice")>()),
  useVoice: (options: VoiceOptions): UseVoice => {
    voiceMock.options = options;
    return {
      state: voiceMock.state,
      supported: true,
      press: vi.fn(),
      cancel: vi.fn(),
      dismiss: voiceMock.dismiss,
    };
  },
}));

const streamMock = vi.hoisted(() => ({
  isStreaming: false,
  send: vi.fn(),
}));
vi.mock("../useChatStream", () => ({
  useChatStream: () => ({
    isStreaming: streamMock.isStreaming,
    send: streamMock.send,
    cancel: vi.fn(),
  }),
}));

function transcript(text: string) {
  const options = voiceMock.options;
  if (!options) throw new Error("ChatScreen no montó useVoice");
  return options.onTranscript(text);
}

function userMessages(sessionId: string) {
  return (useChatStore.getState().messages[sessionId] ?? []).filter((m) => m.role === "user");
}

let sessionId = "";

beforeEach(() => {
  useChatStore.getState().reset();
  useBackendSessionStore.getState().reset();
  localStorage.clear();
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  voiceMock.options = null;
  voiceMock.state = { kind: "idle" };
  voiceMock.dismiss = vi.fn();
  streamMock.isStreaming = false;
  streamMock.send = vi.fn();
  sessionId = useChatStore.getState().createSession("vida");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatScreen — voz", () => {
  it("manda la transcripción como mensaje y devuelve la respuesta para leer", async () => {
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const assistantId = store.startAssistantStream(sessionId, userMessageId);
      store.appendStreamDelta(sessionId, assistantId, "Tenés dos reuniones.");
      store.finishAssistantStream(sessionId, assistantId, { finishReason: "stop" });
      return { started: true, finishReason: "stop" };
    });
    render(<ChatScreen sessionId={sessionId} />);

    await expect(transcript("¿Qué tengo hoy?")).resolves.toBe("Tenés dos reuniones.");
    expect(userMessages(sessionId).map((m) => m.text)).toEqual(["¿Qué tengo hoy?"]);
  });

  it("no lee una respuesta que cerró sin done real", async () => {
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const assistantId = store.startAssistantStream(sessionId, userMessageId);
      store.appendStreamDelta(sessionId, assistantId, "Tenés dos");
      store.finishAssistantStream(sessionId, assistantId);
      return { started: true, finishReason: null };
    });
    render(<ChatScreen sessionId={sessionId} />);

    await expect(transcript("¿Qué tengo hoy?")).resolves.toBeNull();
  });

  it("con otro envío en curso, avisa en vez de perder la toma", async () => {
    streamMock.isStreaming = true;
    render(<ChatScreen sessionId={sessionId} />);

    await expect(transcript("Hola")).rejects.toMatchObject({
      code: "voice_not_sent",
      message: expect.stringMatching(/No pude mandar lo que dijiste/),
    });
    expect(userMessages(sessionId)).toEqual([]);
    expect(streamMock.send).not.toHaveBeenCalled();
  });

  it("si el stream no arrancó, el mensaje queda en error (no colgado en sending) y avisa", async () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({
        started: false,
        finishReason: null,
      }),
    );
    render(<ChatScreen sessionId={sessionId} />);

    await expect(transcript("Hola")).rejects.toMatchObject({ code: "voice_not_sent" });
    expect(userMessages(sessionId).map((m) => m.status)).toEqual(["error"]);
  });

  it("un mensaje escrito corta la voz", () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({
        started: true,
        finishReason: "stop",
      }),
    );
    render(<ChatScreen sessionId={sessionId} />);

    const field = screen.getByLabelText("Escribí tu mensaje");
    fireEvent.change(field, { target: { value: "hola" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(voiceMock.dismiss).toHaveBeenCalledOnce();
    expect(streamMock.send).toHaveBeenCalledOnce();
  });

  it("durante una toma no se puede reintentar un mensaje con error", () => {
    const store = useChatStore.getState();
    const failed = store.appendUserMessage(sessionId, "hola");
    store.setMessageStatus(sessionId, failed, "error");
    voiceMock.state = { kind: "recording" };
    render(<ChatScreen sessionId={sessionId} />);

    expect(screen.getByRole("button", { name: "Reintentar" })).toBeDisabled();
    // El guard de ChatScreen, aunque algo llame al handler igual.
    act(() => listMock.onRetry?.(failed));
    expect(streamMock.send).not.toHaveBeenCalled();
    expect(userMessages(sessionId).map((m) => m.status)).toEqual(["error"]);
  });

  it("reintentar corta la voz (lectura o permiso pendiente) antes de mandar", () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({
        started: true,
        finishReason: "stop",
      }),
    );
    const store = useChatStore.getState();
    const failed = store.appendUserMessage(sessionId, "hola");
    store.setMessageStatus(sessionId, failed, "error");
    voiceMock.state = { kind: "requesting" };
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(voiceMock.dismiss).toHaveBeenCalledOnce();
    expect(streamMock.send).toHaveBeenCalledOnce();
  });

  it("un prompt sugerido también corta la voz (y un permiso pendiente)", () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({
        started: true,
        finishReason: "stop",
      }),
    );
    voiceMock.state = { kind: "requesting" };
    render(<ChatScreen sessionId={sessionId} />);

    const starters = screen.getByRole("list", { name: "Para arrancar" });
    const [chip] = within(starters).getAllByRole("button");
    if (!chip) throw new Error("sin arranques");
    fireEvent.click(chip);
    expect(voiceMock.dismiss).toHaveBeenCalledOnce();
    expect(streamMock.send).toHaveBeenCalledOnce();
  });

  it("un envío escrito que no arrancó deja el mensaje en error, no en sending", async () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({
        started: false,
        finishReason: null,
      }),
    );
    render(<ChatScreen sessionId={sessionId} />);

    const field = screen.getByLabelText("Escribí tu mensaje");
    fireEvent.change(field, { target: { value: "hola" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(userMessages(sessionId).map((m) => m.status)).toEqual(["error"]));
  });
});

describe("ChatScreen — acciones del turno", () => {
  beforeEach(() => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
  });

  function seed(finishReason = "stop") {
    const store = useChatStore.getState();
    const q1 = store.appendUserMessage(sessionId, "¿qué hago hoy?");
    const a1 = store.startAssistantStream(sessionId, q1);
    store.appendStreamDelta(sessionId, a1, "Primero el café.");
    store.finishAssistantStream(sessionId, a1, { finishReason });
    return { q1, a1 };
  }

  function texts() {
    return (useChatStore.getState().messages[sessionId] ?? []).map((m) => m.text);
  }

  it("«Repetir» descarta la última respuesta y pregunta lo mismo en el mismo modo", () => {
    const { q1 } = seed();
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));

    expect(texts()).toEqual(["¿qué hago hoy?"]);
    expect(streamMock.send).toHaveBeenCalledWith(
      { text: "¿qué hago hoy?", mode: "vida", session_id: null },
      q1,
    );
  });

  it("«Seguir» manda un turno nuevo que pide seguir la respuesta cortada", () => {
    seed("length");
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Seguir" }));

    expect(texts()).toEqual(["¿qué hago hoy?", "Primero el café.", CONTINUE_TEXT]);
    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: CONTINUE_TEXT, mode: "vida" }),
      expect.any(String),
    );
  });

  it("editar una pregunta descarta lo que vino después y la manda de nuevo", async () => {
    const { q1 } = seed();
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    fireEvent.change(field, { target: { value: "¿y mañana?" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(texts()).toEqual(["¿y mañana?"]);
    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "¿y mañana?" }),
      q1,
    );
    // El foco vuelve al campo de escritura, como después de cualquier envío.
    await waitFor(() => expect(screen.getByLabelText("Escribí tu mensaje")).toHaveFocus());
  });

  it("con un stream en curso, repetir no hace nada", () => {
    seed();
    streamMock.isStreaming = true;
    render(<ChatScreen sessionId={sessionId} />);

    expect(screen.getByRole("button", { name: "Repetir", hidden: true })).toBeDisabled();
    expect(texts()).toHaveLength(2);
    expect(streamMock.send).not.toHaveBeenCalled();
  });
});

describe("ChatScreen — cita", () => {
  it("lo citado sale como cita de markdown antes del mensaje y se va del campo", async () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: true,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    Range.prototype.getBoundingClientRect = () =>
      ({ top: 300, bottom: 320, left: 0, right: 200, width: 200, height: 20 }) as DOMRect;
    // El hilo ocupa la ventana (jsdom no tiene layout).
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 800,
      left: 0,
      right: 400,
      width: 400,
      height: 800,
    } as DOMRect);
    const store = useChatStore.getState();
    const q = store.appendUserMessage(sessionId, "¿qué hago?");
    const a = store.startAssistantStream(sessionId, q);
    store.appendStreamDelta(sessionId, a, "Llamá a Carla.");
    store.finishAssistantStream(sessionId, a, { finishReason: "stop" });
    render(<ChatScreen sessionId={sessionId} />);

    const range = document.createRange();
    range.selectNodeContents(screen.getByText("Llamá a Carla."));
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent.pointerUp(document);
    fireEvent.click(await screen.findByRole("button", { name: "Citar" }));
    expect(await screen.findByText("«Llamá a Carla.»")).toBeInTheDocument();

    const field = screen.getByLabelText("Escribí tu mensaje");
    fireEvent.change(field, { target: { value: "¿a qué hora?" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "> Llamá a Carla.\n\n¿a qué hora?" }),
      expect.any(String),
    );
    expect(screen.queryByRole("button", { name: "Quitar la cita" })).toBeNull();
  });
});
