import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CONTINUE_AFTER_MAX_LENGTH } from "@ynara/shared-schemas";
import { StrictMode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useActiveModeStore } from "@/stores/mode";
import { useAutoModeStore } from "../autoMode";
import { useBackendSessionStore } from "../backendSessions";
import { useChatStore } from "../store";
import type { ChatStreamOutcome } from "../useChatStream";
import { FIRST_MESSAGE_TTL_MS, queueFirstMessage, takeFirstMessage } from "../useStartChat";
import { TURN_PACE } from "../useTurnPace";
import type { UseVoice, VoiceState } from "../useVoice";
import { ChatScreen, CONTINUE_TEXT, COPY_NOTICE, continueAfterStopAnchor } from "./ChatScreen";

/**
 * El cableado de la voz en la pantalla de chat: qué pasa con una toma cuando
 * el envío no puede salir, qué se lee y qué se deshabilita durante la toma. La
 * máquina de la voz y el stream se mockean (tienen sus propios tests).
 */

const routerMock = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routerMock }));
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
  speakReply: vi.fn(),
  unlock: vi.fn(),
}));
const profileMock = vi.hoisted(() => ({
  preferences: { speak_replies: false, voice_speed: 1 } as Record<string, unknown>,
}));
vi.mock("@/features/profile/api", () => ({
  useMe: () => ({ data: { preferences: profileMock.preferences } }),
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
      speakReply: voiceMock.speakReply,
      unlock: voiceMock.unlock,
    };
  },
}));

const streamMock = vi.hoisted(() => ({
  isStreaming: false,
  send: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("../useChatStream", () => ({
  useChatStream: () => ({
    isStreaming: streamMock.isStreaming,
    send: streamMock.send,
    cancel: streamMock.cancel,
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
  voiceMock.speakReply = vi.fn();
  voiceMock.unlock = vi.fn();
  profileMock.preferences = { speak_replies: false, voice_speed: 1 };
  streamMock.isStreaming = false;
  streamMock.send = vi.fn();
  streamMock.cancel = vi.fn();
  routerMock.push = vi.fn();
  sessionId = useChatStore.getState().createSession("vida");
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Un turno escrito que cierra con `finishReason` y la respuesta dada. */
function streamTyped(reply: string, finishReason: string | null = "stop") {
  streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
    const store = useChatStore.getState();
    const assistantId = store.startAssistantStream(sessionId, userMessageId);
    store.appendStreamDelta(sessionId, assistantId, reply);
    store.finishAssistantStream(sessionId, assistantId, {
      finishReason: finishReason ?? undefined,
    });
    return { started: true, finishReason };
  });
}

describe("ChatScreen — leer las respuestas escritas", () => {
  async function typeAndSend(text: string) {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Escribí tu mensaje"), text);
    await user.keyboard("{Enter}");
  }

  it("con la preferencia prendida, lee una vez la respuesta cerrada", async () => {
    profileMock.preferences = { speak_replies: true, voice_speed: 1.2 };
    streamTyped("Tenés dos reuniones.");
    render(<ChatScreen sessionId={sessionId} />);

    await typeAndSend("¿Qué tengo hoy?");

    await waitFor(() => expect(voiceMock.speakReply).toHaveBeenCalledTimes(1));
    expect(voiceMock.speakReply).toHaveBeenCalledWith("Tenés dos reuniones.");
    expect(voiceMock.unlock).toHaveBeenCalledOnce();
  });

  it("con la preferencia apagada, nunca lee", async () => {
    streamTyped("Tenés dos reuniones.");
    render(<ChatScreen sessionId={sessionId} />);

    await typeAndSend("¿Qué tengo hoy?");

    await waitFor(() => expect(streamMock.send).toHaveBeenCalledOnce());
    expect(voiceMock.speakReply).not.toHaveBeenCalled();
    expect(voiceMock.unlock).not.toHaveBeenCalled();
  });

  it("no lee una respuesta que no cerró con done real", async () => {
    profileMock.preferences = { speak_replies: true, voice_speed: 1 };
    streamTyped("Tenés dos", null);
    render(<ChatScreen sessionId={sessionId} />);

    await typeAndSend("¿Qué tengo hoy?");

    await waitFor(() => expect(streamMock.send).toHaveBeenCalledOnce());
    expect(voiceMock.speakReply).not.toHaveBeenCalled();
  });

  it("no lee el historial al abrir la conversación ni al volver a renderizar", () => {
    profileMock.preferences = { speak_replies: true, voice_speed: 1 };
    const store = useChatStore.getState();
    const userId = store.appendUserMessage(sessionId, "Hola");
    const assistantId = store.startAssistantStream(sessionId, userId);
    store.appendStreamDelta(sessionId, assistantId, "Hola, ¿cómo andás?");
    store.finishAssistantStream(sessionId, assistantId, { finishReason: "stop" });

    const { rerender } = render(<ChatScreen sessionId={sessionId} />);
    rerender(<ChatScreen sessionId={sessionId} />);

    expect(voiceMock.speakReply).not.toHaveBeenCalled();
  });

  it("un mensaje nuevo corta la lectura que esté sonando", async () => {
    profileMock.preferences = { speak_replies: true, voice_speed: 1 };
    streamTyped("Listo.");
    voiceMock.state = { kind: "speaking" };
    render(<ChatScreen sessionId={sessionId} />);
    expect(voiceMock.dismiss).not.toHaveBeenCalled();

    await typeAndSend("Uno");

    expect(voiceMock.dismiss).toHaveBeenCalledOnce();
  });

  it("Escape corta la lectura mientras suena, y no antes", () => {
    render(<ChatScreen sessionId={sessionId} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(voiceMock.dismiss).not.toHaveBeenCalled();

    voiceMock.state = { kind: "speaking" };
    render(<ChatScreen sessionId={sessionId} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(voiceMock.dismiss).toHaveBeenCalled();
  });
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

  it("un arranque tocado en la tab Chat se manda una sola vez al abrir la conversación", async () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    queueFirstMessage(sessionId, "¿Qué tengo mañana?");
    const { unmount } = render(<ChatScreen sessionId={sessionId} />);

    await waitFor(() => expect(streamMock.send).toHaveBeenCalledOnce());
    expect(userMessages(sessionId).map((m) => m.text)).toEqual(["¿Qué tengo mañana?"]);
    unmount();
    render(<ChatScreen sessionId={sessionId} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(streamMock.send).toHaveBeenCalledOnce();
  });

  it("en StrictMode, un arranque de la tab Chat se manda una sola vez", async () => {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    queueFirstMessage(sessionId, "¿Qué tengo mañana?");
    render(
      <StrictMode>
        <ChatScreen sessionId={sessionId} />
      </StrictMode>,
    );

    await waitFor(() => expect(streamMock.send).toHaveBeenCalledOnce());
    expect(userMessages(sessionId).map((m) => m.text)).toEqual(["¿Qué tengo mañana?"]);
  });

  it("un arranque que quedó en la cola no se manda al reabrir la conversación mucho después", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    queueFirstMessage(sessionId, "¿Qué tengo mañana?");
    // La pantalla se abre y se desmonta antes de que dispare su timer.
    render(
      <StrictMode>
        <ChatScreen sessionId={sessionId} />
      </StrictMode>,
    ).unmount();
    vi.setSystemTime(Date.now() + FIRST_MESSAGE_TTL_MS + 1);

    render(
      <StrictMode>
        <ChatScreen sessionId={sessionId} />
      </StrictMode>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(streamMock.send).not.toHaveBeenCalled();
    expect(userMessages(sessionId)).toEqual([]);
  });

  it("sin sesión para mandarlo, el arranque no se saca de la cola", async () => {
    streamMock.send = vi.fn();
    queueFirstMessage("sin-sesion", "¿Qué tengo mañana?");
    render(<ChatScreen sessionId="sin-sesion" />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(streamMock.send).not.toHaveBeenCalled();
    expect(takeFirstMessage("sin-sesion")).toBe("¿Qué tengo mañana?");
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

describe("ChatScreen — la cabecera mientras el turno sigue", () => {
  it("el orbe no vuelve a latir hasta que terminan de entrar las palabras", () => {
    // El ritmo de las palabras corre con cuadros y `performance.now()`: con el
    // reloj falso, el test no depende de cuánto tarda la máquina.
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const store = useChatStore.getState();
    const q = store.appendUserMessage(sessionId, "contame algo");
    const a = store.startAssistantStream(sessionId, q);
    const { container } = render(<ChatScreen sessionId={sessionId} />);
    const core = () =>
      container.querySelector("header")?.querySelector<HTMLElement>(".anim-orb-core");

    // El stream cierra (el hook ya no está en curso) con el texto todavía por entrar.
    act(() => {
      store.appendStreamDelta(
        sessionId,
        a,
        "Había una vez un faro en la costa que encendía su luz cada noche para los barcos.",
      );
      store.finishAssistantStream(sessionId, a, { finishReason: "stop" });
    });
    expect(streamMock.isStreaming).toBe(false);
    expect(core()?.style.animationPlayState).toBe("paused");

    // A 30 ms por palabra, las 17 entran en ~0,5 s: a los 100 ms siguen entrando.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(core()?.style.animationPlayState).toBe("paused");
    // Pasado `maxBehind` (1,5 s) entró todo, y el orbe vuelve a latir.
    act(() => {
      vi.advanceTimersByTime(TURN_PACE.maxBehind * 1000 + 100);
    });
    expect(core()?.style.animationPlayState).toBe("");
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

  it("«Más corta» pregunta lo mismo y manda la instrucción aparte, no como palabras de la persona", async () => {
    const user = userEvent.setup();
    const { q1 } = seed();
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Repetir de otra forma" }));
    const shorter = screen.getByRole("menuitem", { name: "Más corta" });
    expect(shorter).toHaveFocus();
    await user.click(shorter);

    expect(texts()).toEqual(["¿qué hago hoy?"]);
    expect(screen.queryByText(/Respondé más corto/)).toBeNull();
    // El pie de la respuesta se fue con ella: el foco va al campo, no al <body>.
    await waitFor(() => expect(screen.getByLabelText("Escribí tu mensaje")).toHaveFocus());
    expect(streamMock.send).toHaveBeenCalledWith(
      { text: "¿qué hago hoy?", mode: "vida", session_id: null, instruction: "shorter" },
      q1,
    );

    // Si falla, reintentar manda la variante, no la pregunta pelada.
    act(() => useChatStore.getState().setMessageStatus(sessionId, q1, "error"));
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(streamMock.send).toHaveBeenLastCalledWith(
      {
        text: "¿qué hago hoy?",
        mode: "vida",
        session_id: null,
        replace_stopped: true,
        instruction: "shorter",
      },
      q1,
    );
  });

  it("el menú de «Repetir» se cierra con Escape y devuelve el foco al chevron", async () => {
    const user = userEvent.setup();
    seed();
    render(<ChatScreen sessionId={sessionId} />);

    const chevron = screen.getByRole("button", { name: "Repetir de otra forma" });
    await user.click(chevron);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Más detallada" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(chevron).toHaveFocus();
    expect(streamMock.send).not.toHaveBeenCalled();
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

  it("«Seguir» después de detener una respuesta pide seguir desde sus últimas palabras", () => {
    const store = useChatStore.getState();
    const q1 = store.appendUserMessage(sessionId, "¿qué hago hoy?");
    const a1 = store.startAssistantStream(sessionId, q1);
    store.appendStreamDelta(sessionId, a1, "Primero el café y después, con calma, el mail.");
    store.cancelAssistantStream(sessionId, a1);
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Seguir" }));

    // La burbuja y el texto dicen «Seguí»; desde dónde va aparte.
    expect(texts().at(-1)).toBe("Seguí");
    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Seguí",
        mode: "vida",
        instruction: "continue",
        continue_after: "y después, con calma, el mail",
      }),
      expect.any(String),
    );
  });

  it("«Repetir» un «Seguí» sigue desde las mismas palabras, no desde el final", () => {
    const store = useChatStore.getState();
    const q1 = store.appendUserMessage(sessionId, "¿qué hago hoy?");
    const a1 = store.startAssistantStream(sessionId, q1);
    store.appendStreamDelta(sessionId, a1, "Primero el café y después, con calma, el mail.");
    store.cancelAssistantStream(sessionId, a1);
    const resume = { instruction: "continue", continue_after: "con calma, el mail" } as const;
    const q2 = store.appendUserMessage(sessionId, "Seguí", resume);
    const a2 = store.startAssistantStream(sessionId, q2);
    store.appendStreamDelta(sessionId, a2, "Después, la reunión.");
    store.finishAssistantStream(sessionId, a2, { finishReason: "stop" });
    render(<ChatScreen sessionId={sessionId} />);

    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));

    expect(texts().at(-1)).toBe("Seguí");
    expect(streamMock.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Seguí", ...resume }),
      q2,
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

describe("ChatScreen — detener y reintentar", () => {
  it("detener no toca el campo: la pregunta detenida queda en el hilo", async () => {
    const user = userEvent.setup();
    streamMock.isStreaming = true;
    render(<ChatScreen sessionId={sessionId} />);

    await user.type(screen.getByLabelText("Escribí tu mensaje"), "y el jueves");
    await user.click(screen.getByRole("button", { name: "Detener" }));

    expect(streamMock.cancel).toHaveBeenCalledWith();
    expect(screen.getByLabelText("Escribí tu mensaje")).toHaveValue("y el jueves");
  });

  /**
   * Una pregunta detenida antes de la respuesta, en una conversación con sesión
   * del backend. `saved`: el backend la aceptó y la guarda en esa sesión.
   */
  function seedStopped(saved: boolean) {
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    const store = useChatStore.getState();
    const q0 = store.appendUserMessage(sessionId, "antes");
    const a0 = store.startAssistantStream(sessionId, q0);
    store.appendStreamDelta(sessionId, a0, "Dale.");
    store.finishAssistantStream(sessionId, a0, { finishReason: "stop", backendSessionId: "b-1" });
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-1");
    const q = store.appendUserMessage(sessionId, "¿qué tengo mañana?");
    store.cancelAssistantStream(sessionId, store.startAssistantStream(sessionId, q), {
      savedIn: saved ? "b-1" : null,
    });
    return q;
  }

  it("mandar de nuevo una pregunta que el backend aceptó le pide reemplazar ese turno (replace_stopped)", async () => {
    const user = userEvent.setup();
    const q = seedStopped(true);
    render(<ChatScreen sessionId={sessionId} />);

    expect(screen.getByText("Detenida")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "¿qué tengo mañana?",
        session_id: "b-1",
        replace_stopped: true,
      }),
      q,
    );
  });

  /** Se cortó la red con parte de la respuesta a la vista: el backend la termina y la guarda. */
  function seedCut() {
    seedStopped(false);
    const store = useChatStore.getState();
    const q = store.appendUserMessage(sessionId, "contame un cuento");
    const a = store.startAssistantStream(sessionId, q);
    store.appendStreamDelta(sessionId, a, "Había una");
    store.failAssistantStream(sessionId, a, undefined, { accepted: true, savedIn: "b-1" });
    return q;
  }

  it("con la respuesta cortada por la red y texto a la vista, reintentar también reemplaza", async () => {
    const user = userEvent.setup();
    const q = seedCut();
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "contame un cuento",
        session_id: "b-1",
        replace_stopped: true,
      }),
      q,
    );
  });

  it("si el backend no deja reemplazarla, la pregunta queda una sola vez, para mandarla como nueva", async () => {
    const user = userEvent.setup();
    seedCut();
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const a = store.startAssistantStream(sessionId, userMessageId);
      store.failAssistantStream(sessionId, a, "session_ended");
      return { started: true, finishReason: null };
    });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    await screen.findByRole("button", { name: "Mandar" });
    const texts = (useChatStore.getState().messages[sessionId] ?? []).map((m) => m.text);
    expect(texts).toEqual(["antes", "Dale.", "¿qué tengo mañana?", "contame un cuento"]);
  });

  it("si el backend no llegó a aceptarla, se manda sin reemplazar nada", async () => {
    const user = userEvent.setup();
    const q = seedStopped(false);
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    const [req] = streamMock.send.mock.lastCall ?? [];
    expect(req).toMatchObject({ text: "¿qué tengo mañana?", session_id: "b-1" });
    expect(req).not.toHaveProperty("replace_stopped");
    expect(streamMock.send.mock.lastCall?.[1]).toBe(q);
  });

  it.each([
    ["cortada antes de saber su sesión", true],
    ["que quedó sin marca al cerrarse la pestaña", false],
  ])("la primera de una charla, %s, también se reemplaza", async (_, marked) => {
    const user = userEvent.setup();
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    const store = useChatStore.getState();
    const { firstBackendId } = store.sessions[sessionId] ?? {};
    const q = store.appendUserMessage(sessionId, "hola");
    store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q), undefined, {
      savedIn: marked ? (firstBackendId ?? null) : null,
    });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hola", session_id: null, replace_stopped: true }),
      q,
    );
  });

  it("la que se cortó al elegir otro modo a mano se reemplaza en la sesión que abría", async () => {
    const user = userEvent.setup();
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    const store = useChatStore.getState();
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-1");
    const before = store.appendUserMessage(sessionId, "hola");
    const answer = store.startAssistantStream(sessionId, before);
    store.appendStreamDelta(sessionId, answer, "buenas");
    store.finishAssistantStream(sessionId, answer, { finishReason: "stop" });
    store.setSessionMode(sessionId, "estudio");
    const q = store.appendUserMessage(sessionId, "explicame derivadas");
    store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q), undefined, {
      savedIn: store.renewFirstBackendId(sessionId),
    });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(streamMock.send).toHaveBeenCalledWith(
      { text: "explicame derivadas", mode: "estudio", session_id: null, replace_stopped: true },
      q,
    );
  });

  it("con otra pregunta en la charla, una que quedó sin marca sale sin reemplazar nada", async () => {
    const user = userEvent.setup();
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    const store = useChatStore.getState();
    for (const text of ["una", "otra"]) {
      const q = store.appendUserMessage(sessionId, text);
      store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q));
    }
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getAllByRole("button", { name: "Reintentar" }).at(-1) as HTMLElement);

    expect(streamMock.send.mock.lastCall?.[0]).toMatchObject({ text: "otra", session_id: null });
    expect(streamMock.send.mock.lastCall?.[0]).not.toHaveProperty("replace_stopped");
  });

  it("si no se sabe si llegó y la anterior decía lo mismo, no arriesga ese intercambio", async () => {
    const user = userEvent.setup();
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
    const store = useChatStore.getState();
    useBackendSessionStore.getState().setBackendSessionId(sessionId, "b-1");
    const answered = store.appendUserMessage(sessionId, "Sí");
    const answer = store.startAssistantStream(sessionId, answered);
    store.appendStreamDelta(sessionId, answer, "dale");
    store.finishAssistantStream(sessionId, answer, { finishReason: "stop" });
    const q = store.appendUserMessage(sessionId, "Sí");
    store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q), undefined, {
      savedIn: "b-1",
    });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    const [req, messageId] = streamMock.send.mock.lastCall ?? [];
    expect(messageId).toBe(q);
    expect(req).toMatchObject({ text: "Sí", session_id: "b-1" });
    expect(req).not.toHaveProperty("replace_stopped");
  });

  it("si después se mandó otra pregunta, mandarla de nuevo no borra ese intercambio", async () => {
    const user = userEvent.setup();
    const q = seedStopped(true);
    const store = useChatStore.getState();
    const b = store.appendUserMessage(sessionId, "otra cosa");
    const ab = store.startAssistantStream(sessionId, b);
    store.appendStreamDelta(sessionId, ab, "Hecho.");
    store.finishAssistantStream(sessionId, ab, { finishReason: "stop", backendSessionId: "b-1" });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    const [req, id] = streamMock.send.mock.lastCall ?? [];
    expect(id).toBe(q);
    expect(req).not.toHaveProperty("replace_stopped");
  });

  it("detenida y después un reintento que chocó con el 429: el siguiente reintento sigue reemplazando", async () => {
    const user = userEvent.setup();
    const q = seedStopped(true);
    // El reenvío rápido choca con el lock del turno anterior (429, antes del 200).
    const store = useChatStore.getState();
    store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q), "rate_limited");
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "¿qué tengo mañana?",
        session_id: "b-1",
        replace_stopped: true,
      }),
      q,
    );
  });

  it("un reemplazo que el backend aceptó y después falló no vuelve a borrar", async () => {
    const user = userEvent.setup();
    const q = seedStopped(true);
    const store = useChatStore.getState();
    store.failAssistantStream(sessionId, store.startAssistantStream(sessionId, q), undefined, {
      accepted: true,
    });
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(streamMock.send.mock.lastCall?.[0]).not.toHaveProperty("replace_stopped");
  });

  it("si el reenvío sale a otra sesión, no reemplaza nada", async () => {
    const user = userEvent.setup();
    const q = seedStopped(true);
    // La persona eligió otro modo para lo que sigue: el turno sale sin la sesión.
    useChatStore.getState().setSessionMode(sessionId, "estudio");
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    const [req, id] = streamMock.send.mock.lastCall ?? [];
    expect(id).toBe(q);
    expect(req).toMatchObject({ mode: "estudio", session_id: null });
    expect(req).not.toHaveProperty("replace_stopped");
  });

  it("no reintenta antes del plazo de un 429", () => {
    const store = useChatStore.getState();
    const q = store.appendUserMessage(sessionId, "hola");
    const a = store.startAssistantStream(sessionId, q);
    store.failAssistantStream(sessionId, a, "rate_limited", { retryAfterSeconds: 30 });
    render(<ChatScreen sessionId={sessionId} />);

    expect(screen.getByRole("button", { name: "Reintentar (30 s)" })).toBeDisabled();
    act(() => listMock.onRetry?.(q));
    expect(streamMock.send).not.toHaveBeenCalled();
  });
});

describe("continueAfterStopAnchor", () => {
  it("toma las últimas seis palabras, sin el signo final", () => {
    expect(continueAfterStopAnchor("Uno dos tres cuatro cinco seis siete.")).toBe(
      "dos tres cuatro cinco seis siete",
    );
  });

  it("cita las palabras sin el markdown", () => {
    expect(
      continueAfterStopAnchor(
        "## Plan\n- Llamá a **Carla** y mirá [la agenda](https://x.y) `hoy`.",
      ),
    ).toBe("Carla y mirá la agenda hoy");
  });

  it("no pasa del tope del backend", () => {
    const anchor = continueAfterStopAnchor(`fin ${"a".repeat(CONTINUE_AFTER_MAX_LENGTH + 50)}`);
    expect(anchor.length).toBeLessThanOrEqual(CONTINUE_AFTER_MAX_LENGTH);
    expect(anchor).not.toBe("");
  });

  it("corta sin partir un carácter de dos unidades (emoji)", () => {
    // 251 caracteres, 501 unidades UTF-16: cortar las últimas 200 unidades
    // empezaría en la mitad de un emoji.
    const anchor = continueAfterStopAnchor(`${"\u{1F600}".repeat(250)}a`);
    expect(anchor.length).toBeLessThanOrEqual(CONTINUE_AFTER_MAX_LENGTH);
    expect(anchor).toBe(`${"\u{1F600}".repeat(99)}a`);
    expect(anchor.isWellFormed()).toBe(true);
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

describe("ChatScreen — atajos de teclado", () => {
  // jsdom no implementa showModal/close del <dialog> (la hoja de atajos).
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
    };
  });

  function seed() {
    const store = useChatStore.getState();
    const q1 = store.appendUserMessage(sessionId, "¿qué hago hoy?");
    const a1 = store.startAssistantStream(sessionId, q1);
    store.appendStreamDelta(sessionId, a1, "Primero el café.");
    store.finishAssistantStream(sessionId, a1, { finishReason: "stop" });
  }

  it("«?» fuera de un campo abre la hoja de atajos; Escape la cierra", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);

    // Fuera de un campo (un rAF de otro test puede haber dejado el foco ahí).
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Atajos de teclado" });
    expect(within(sheet).getByText("Copiar la última respuesta")).toBeInTheDocument();

    fireEvent(sheet, new Event("cancel", { cancelable: true }));
    await waitFor(() =>
      expect(screen.queryByText("Copiar la última respuesta")).not.toBeInTheDocument(),
    );
  });

  it("«?» dentro del campo se escribe; Ctrl+/ abre la hoja igual", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);
    const field = screen.getByLabelText("Escribí tu mensaje");

    await user.type(field, "¿y?");
    expect(field).toHaveValue("¿y?");
    expect(screen.queryByText("Copiar la última respuesta")).not.toBeInTheDocument();

    await user.keyboard("{Control>}/{/Control}");
    expect(screen.getByRole("dialog", { name: "Atajos de teclado" })).toBeInTheDocument();
  });

  it("«/» lleva el foco al campo de escritura", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("/");
    const field = screen.getByLabelText("Escribí tu mensaje");
    expect(field).toHaveFocus();
    expect(field).toHaveValue("");
  });

  it("Ctrl+Shift+X abre una conversación nueva", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
    expect(routerMock.push).toHaveBeenCalledWith(
      expect.stringMatching(/^\/chat\/(?!${sessionId})/),
    );
  });

  it("Escape con una respuesta en curso la detiene, esté donde esté el foco", async () => {
    const user = userEvent.setup();
    seed();
    streamMock.isStreaming = true;
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("{Escape}");
    expect(streamMock.cancel).toHaveBeenCalledTimes(1);
  });

  it("Escape sin respuesta en curso no detiene nada", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("{Escape}");
    expect(streamMock.cancel).not.toHaveBeenCalled();
  });

  it("Ctrl+Shift+F copia la última respuesta y lo dice", async () => {
    const user = userEvent.setup();
    seed();
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("{Control>}{Shift>}F{/Shift}{/Control}");
    expect(await screen.findByText(COPY_NOTICE.copied)).toBeInTheDocument();
    await expect(navigator.clipboard.readText()).resolves.toBe("Primero el café.");
  });

  it("Ctrl+Shift+F sin respuesta dice que no hay nada para copiar", async () => {
    const user = userEvent.setup();
    render(<ChatScreen sessionId={sessionId} />);

    await user.keyboard("{Control>}{Shift>}F{/Shift}{/Control}");
    expect(await screen.findByText(COPY_NOTICE.empty)).toBeInTheDocument();
  });

  it("↑ con el campo vacío edita la última pregunta; Escape vuelve al campo", async () => {
    const user = userEvent.setup();
    seed();
    render(<ChatScreen sessionId={sessionId} />);

    await user.click(screen.getByLabelText("Escribí tu mensaje"));
    await user.keyboard("{ArrowUp}");
    const edit = await screen.findByRole("textbox", { name: "Editá tu pregunta" });
    expect(edit).toHaveValue("¿qué hago hoy?");
    await waitFor(() => expect(edit).toHaveFocus());

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Editá tu pregunta" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Escribí tu mensaje")).toHaveFocus());
  });
});

describe("ChatScreen — modo automático (ADR-035)", () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(() => {
    useActiveModeStore.getState().reset();
    streamMock.send = vi.fn(
      async (): Promise<ChatStreamOutcome> => ({ started: true, finishReason: "stop" }),
    );
  });

  afterEach(() => {
    useAutoModeStore.setState({ enabled: false });
  });

  /** Un intercambio entero, guardado en la sesión `b-<mode>` del backend. */
  function exchange(id: string, question: string, mode: "bienestar" | "estudio") {
    const store = useChatStore.getState();
    const q = store.appendUserMessage(id, question);
    const a = store.startAssistantStream(id, q);
    store.appendStreamDelta(id, a, `Respuesta a ${question}`);
    store.finishAssistantStream(id, a, {
      finishReason: "stop",
      mode,
      backendSessionId: `b-${mode}`,
    });
    useBackendSessionStore.getState().setBackendSessionId(id, `b-${mode}`);
    return q;
  }

  /** Una conversación en «Automático» con una respuesta que Ynara dio en `mode`. */
  function seedAuto(mode: "bienestar" | "estudio" = "bienestar") {
    const id = useChatStore.getState().createSession("vida", { auto: true });
    const q1 = exchange(id, "hoy no puedo más", mode);
    return { id, q1 };
  }

  function threadOf(id: string) {
    return (useChatStore.getState().messages[id] ?? []).map((m) => m.text);
  }

  function send(text: string) {
    const field = screen.getByLabelText("Escribí tu mensaje");
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: "Enter" });
  }

  it("con el flag prendido, un mensaje nuevo sale en auto con la sesión del backend", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto();
    render(<ChatScreen sessionId={id} />);

    send("¿y mañana?");

    expect(streamMock.send).toHaveBeenCalledWith(
      { text: "¿y mañana?", mode: "auto", session_id: "b-bienestar" },
      expect.any(String),
    );
  });

  it("con el flag apagado sale en el modo de la última respuesta y no muestra el modo", () => {
    const { id } = seedAuto();
    render(<ChatScreen sessionId={id} />);

    expect(screen.queryByRole("button", { name: /respondí en/i })).not.toBeInTheDocument();
    send("¿y mañana?");

    expect(streamMock.send).toHaveBeenCalledWith(
      { text: "¿y mañana?", mode: "bienestar", session_id: "b-bienestar" },
      expect.any(String),
    );
  });

  it("«Repetir», sus variantes y editar salen en auto, no en el modo de la respuesta", async () => {
    const user = userEvent.setup();
    useAutoModeStore.setState({ enabled: true });
    const { id, q1 } = seedAuto();
    const { unmount } = render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    expect(streamMock.send).toHaveBeenLastCalledWith(
      {
        text: "hoy no puedo más",
        mode: "auto",
        session_id: "b-bienestar",
        drop_last_turns: 1,
      },
      q1,
    );
    unmount();

    const second = seedAuto("estudio");
    const { unmount: unmountSecond } = render(<ChatScreen sessionId={second.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    fireEvent.change(field, { target: { value: "explicame derivadas" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(streamMock.send).toHaveBeenLastCalledWith(
      {
        text: "explicame derivadas",
        mode: "auto",
        session_id: "b-estudio",
        drop_last_turns: 1,
      },
      second.q1,
    );
    unmountSecond();

    const third = seedAuto("estudio");
    render(<ChatScreen sessionId={third.id} />);
    await user.click(screen.getByRole("button", { name: "Repetir de otra forma" }));
    await user.click(screen.getByRole("menuitem", { name: "Más corta" }));
    expect(streamMock.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "auto", session_id: "b-estudio", drop_last_turns: 1 }),
      third.q1,
    );
  });

  it("«Seguir» una respuesta detenida sin modo anotado sale en auto, en la sesión donde quedó", () => {
    // El turno detenido fue a otra sesión (el clasificador eligió otro modo): al
    // cortar, la conversación adoptó esa sesión, pero el parcial no sabe su modo.
    // Fijar el modo de la conversación daría 409 contra esa sesión.
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    const store = useChatStore.getState();
    const q = store.appendUserMessage(id, "explicame derivadas");
    const a = store.startAssistantStream(id, q);
    store.appendStreamDelta(id, a, "Una derivada mide cuánto cambia algo");
    store.cancelAssistantStream(id, a, { savedIn: "b-estudio" });
    useBackendSessionStore.getState().setBackendSessionId(id, "b-estudio");
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Seguir" }));

    expect(streamMock.send).toHaveBeenLastCalledWith(
      {
        text: "Seguí",
        mode: "auto",
        session_id: "b-estudio",
        instruction: "continue",
        continue_after: "Una derivada mide cuánto cambia algo",
      },
      expect.any(String),
    );
  });

  it("«Seguir» sale en el modo de la respuesta cortada, no en auto, con su sesión", () => {
    useAutoModeStore.setState({ enabled: true });
    const id = useChatStore.getState().createSession("vida", { auto: true });
    const store = useChatStore.getState();
    const q = store.appendUserMessage(id, "contame de derivadas");
    const a = store.startAssistantStream(id, q);
    store.appendStreamDelta(id, a, "Una derivada mide");
    store.finishAssistantStream(id, a, {
      finishReason: "length",
      mode: "estudio",
      backendSessionId: "b-estudio",
    });
    useBackendSessionStore.getState().setBackendSessionId(id, "b-estudio");
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Seguir" }));

    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: CONTINUE_TEXT, mode: "estudio", session_id: "b-estudio" },
      expect.any(String),
    );
  });

  /**
   * Una pregunta detenida que el backend guarda en `savedIn` (la cabecera del
   * 200). Como `useChatStream` al cortar, la conversación pasa a esa sesión.
   */
  function stop(id: string, question: string, savedIn: string) {
    const store = useChatStore.getState();
    const q = store.appendUserMessage(id, question);
    store.cancelAssistantStream(id, store.startAssistantStream(id, q), { savedIn });
    useBackendSessionStore.getState().setBackendSessionId(id, savedIn);
    return q;
  }

  it("una pregunta detenida que el clasificador llevó a otra sesión se reemplaza ahí", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    const q = stop(id, "explicame derivadas", "b-estudio");
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "explicame derivadas", mode: "auto", session_id: "b-estudio", replace_stopped: true },
      q,
    );
  });

  it("en un chat nuevo, la pregunta detenida se reemplaza en la sesión que abrió", () => {
    useAutoModeStore.setState({ enabled: true });
    const id = useChatStore.getState().createSession("vida", { auto: true });
    const q = stop(id, "hola", "b-nueva");
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Mandar de nuevo" }));

    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "hola", mode: "auto", session_id: "b-nueva", replace_stopped: true },
      q,
    );
  });

  it("una edición que cruza un cambio de sesión sale como mensaje nuevo, sin olvidar", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    exchange(id, "explicame derivadas", "estudio");
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0] as HTMLElement);
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    fireEvent.change(field, { target: { value: "hoy estoy mejor" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "hoy estoy mejor", mode: "auto", session_id: "b-estudio" },
      expect.any(String),
    );
    expect(threadOf(id)).toEqual([
      "hoy no puedo más",
      "Respuesta a hoy no puedo más",
      "explicame derivadas",
      "Respuesta a explicame derivadas",
      "hoy estoy mejor",
    ]);
  });

  it("si la sesión ya cerró (409 session_ended), vuelve el hilo y ofrece mandarla como nueva", async () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const assistantId = store.startAssistantStream(id, userMessageId);
      store.failAssistantStream(id, assistantId, "session_ended");
      return { started: true, finishReason: null };
    });
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox", { name: "Editá tu pregunta" });
    fireEvent.change(field, { target: { value: "hoy estoy mejor" } });
    fireEvent.keyDown(field, { key: "Enter" });

    // El hilo de antes vuelve entero y la pregunta editada queda al final, con su texto.
    await waitFor(() =>
      expect(threadOf(id)).toEqual([
        "hoy no puedo más",
        "Respuesta a hoy no puedo más",
        "hoy estoy mejor",
      ]),
    );
    expect(
      screen.getByText("Esta charla ya cerró. Mandalo como mensaje nuevo."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // «Mandar» la manda como mensaje nuevo: sin olvidar turnos.
    fireEvent.click(screen.getByRole("button", { name: "Mandar" }));
    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "hoy estoy mejor", mode: "auto", session_id: "b-bienestar" },
      expect.any(String),
    );
  });

  it("una variante rechazada (409) vuelve como mensaje nuevo y se manda con su instrucción", async () => {
    const user = userEvent.setup();
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const assistantId = store.startAssistantStream(id, userMessageId);
      store.failAssistantStream(id, assistantId, "session_ended");
      return { started: true, finishReason: null };
    });
    render(<ChatScreen sessionId={id} />);

    await user.click(screen.getByRole("button", { name: "Repetir de otra forma" }));
    await user.click(screen.getByRole("menuitem", { name: "Más detallada" }));
    await waitFor(() => expect(threadOf(id).at(-1)).toBe("hoy no puedo más"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mandar" })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Mandar" }));
    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "hoy no puedo más", mode: "auto", session_id: "b-bienestar", instruction: "longer" },
      expect.any(String),
    );
  });

  it("si ese intercambio no se puede cambiar (409 turn_not_replaceable), vuelve el hilo igual", async () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    streamMock.send = vi.fn(async (_body, userMessageId: string): Promise<ChatStreamOutcome> => {
      const store = useChatStore.getState();
      const assistantId = store.startAssistantStream(id, userMessageId);
      store.failAssistantStream(id, assistantId, "turn_not_replaceable");
      return { started: true, finishReason: null };
    });
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    // Salió como reemplazo (olvidando el intercambio), no como mensaje nuevo.
    expect(streamMock.send).toHaveBeenCalledWith(
      expect.objectContaining({ drop_last_turns: 1 }),
      expect.any(String),
    );

    await waitFor(() =>
      expect(threadOf(id)).toEqual([
        "hoy no puedo más",
        "Respuesta a hoy no puedo más",
        "hoy no puedo más",
      ]),
    );
    expect(
      screen.getByText("Ese mensaje no se puede cambiar. Mandalo como mensaje nuevo."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("turn-failure")).toBeNull();
    expect(screen.getByRole("button", { name: "Mandar" })).toBeEnabled();
  });

  it("la respuesta dice su modo; tocarlo cambia el modo de los próximos mensajes", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto();
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Respondí en Bienestar. Elegir el modo de lo que sigue" }),
    );
    fireEvent.click(screen.getByText("Estudio", { exact: true }).closest("button") as HTMLElement);

    // Sigue siendo la misma conversación: no se navega a otra.
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(Object.keys(useChatStore.getState().sessions)).toEqual([sessionId, id]);
    send("¿qué es una integral?");
    // Otro modo que el de la sesión del backend: sale sin session_id (sin 409).
    expect(streamMock.send).toHaveBeenLastCalledWith(
      { text: "¿qué es una integral?", mode: "estudio", session_id: null },
      expect.any(String),
    );
  });

  it("la cabecera dice «Automático» y abre la misma hoja, sin arrancar otra conversación", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto();
    render(<ChatScreen sessionId={id} />);

    fireEvent.click(screen.getByRole("button", { name: "Modo Automático. Cambiar de modo" }));
    fireEvent.click(screen.getByText("Vida", { exact: true }).closest("button") as HTMLElement);

    expect(routerMock.push).not.toHaveBeenCalled();
    expect(useChatStore.getState().sessions[id]?.requestMode).toBe("vida");
    // Corregir el modo de una conversación no cambia con qué arrancan las nuevas.
    expect(useActiveModeStore.getState()).toMatchObject({ mode: null, auto: true });
  });

  it("el modo se ve en la última respuesta y donde cambió; si se repite, espera", () => {
    useAutoModeStore.setState({ enabled: true });
    const { id } = seedAuto("bienestar");
    const store = useChatStore.getState();
    for (const mode of ["bienestar", "estudio"] as const) {
      const q = store.appendUserMessage(id, "otra");
      const a = store.startAssistantStream(id, q);
      store.appendStreamDelta(id, a, "Dale.");
      store.finishAssistantStream(id, a, { finishReason: "stop", mode });
    }
    render(<ChatScreen sessionId={id} />);

    const chips = screen.getAllByRole("button", { name: /^Respondí en/ });
    expect(chips.map((c) => c.getAttribute("aria-label")?.split(".")[0])).toEqual([
      "Respondí en Bienestar",
      "Respondí en Bienestar",
      "Respondí en Estudio",
    ]);
    expect(chips.map((c) => c.className.includes("opacity-0"))).toEqual([false, true, false]);
    // Sin hover no hay cómo revelarlo: el que espera tampoco guarda su ancho, pero
    // sigue al alcance de un lector de pantalla y del teclado (no `display: none`).
    expect(chips.map((c) => c.className.includes("[@media(hover:none)]:sr-only"))).toEqual([
      false,
      true,
      false,
    ]);
    expect(chips.some((c) => c.className.includes("[@media(hover:none)]:hidden"))).toBe(false);
  });
});
