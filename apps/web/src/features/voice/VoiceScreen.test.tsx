import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UseVoice, VoiceState } from "@/features/chat/useVoice";

let mockPathname = "/hoy";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push, replace: vi.fn() }),
}));
let handsFree = false;
vi.mock("@ynara/core/features/profile", () => ({
  useMe: () => ({ data: { preferences: { hands_free: handsFree } } }),
}));
const toast = vi.fn();
vi.mock("@/components/kit/ToastStack", () => ({ useToast: () => toast }));
// El stream real va contra la red: acá solo importa que exista.
vi.mock("@/features/chat/useChatStream", () => ({
  useChatStream: () => ({ send: vi.fn(), cancel: vi.fn(), isStreaming: false }),
}));

// La máquina de la voz se controla desde el test (su propio test la cubre entera).
let voiceState: VoiceState = { kind: "idle" };
let supported = true;
const press = vi.fn();
const cancel = vi.fn();
const dismiss = vi.fn();
let onTranscript: ((text: string) => Promise<string | null>) | null = null;
vi.mock("@/features/chat/useVoice", () => ({
  useVoice: (opts: { onTranscript: (text: string) => Promise<string | null> }): UseVoice => {
    onTranscript = opts.onTranscript;
    return {
      state: voiceState,
      supported,
      press,
      cancel,
      dismiss,
      speakReply: vi.fn(),
      unlock: vi.fn(),
    };
  },
}));

const { useChatStore } = await import("@/features/chat/store");
const { CUT_TOAST, SAVED_TOAST, VoiceScreen, VOICE_HINT, VOICE_STATE_TEXT } = await import(
  "./VoiceScreen"
);

function screenAt(active: boolean) {
  return (
    <VoiceScreen
      active={active}
      onClose={() => {}}
      onReady={() => {}}
      onListeningChange={() => {}}
    />
  );
}

/** La charla que abrió la voz (fuera de `/chat/[id]`). */
function openedSession(): string {
  const [id] = Object.keys(useChatStore.getState().sessions);
  if (!id) throw new Error("la voz no abrió ninguna charla");
  return id;
}

function renderScreen(active = true) {
  const onClose = vi.fn();
  const utils = render(
    <VoiceScreen
      active={active}
      onClose={onClose}
      onReady={() => {}}
      onListeningChange={() => {}}
    />,
  );
  return { onClose, ...utils };
}

beforeEach(() => {
  mockPathname = "/hoy";
  voiceState = { kind: "idle" };
  supported = true;
  handsFree = false;
  onTranscript = null;
  toast.mockReset();
  push.mockReset();
  press.mockReset();
  cancel.mockReset();
  dismiss.mockReset();
  useChatStore.getState().reset();
});

describe("VoiceScreen", () => {
  it("al entrar escucha (una sola vez) y dice el estado", () => {
    renderScreen();
    expect(press).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent(VOICE_STATE_TEXT.idle);
    expect(screen.getByText(VOICE_HINT.start)).toBeInTheDocument();
  });

  it("cada estado mueve el diamante y cambia lo que hace tocarlo", () => {
    voiceState = { kind: "recording" };
    const { rerender } = renderScreen();
    expect(screen.getByRole("button", { name: "Terminar y mandar" })).toBeInTheDocument();
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "listening");

    voiceState = { kind: "waiting" };
    rerender(
      <VoiceScreen active onClose={() => {}} onReady={() => {}} onListeningChange={() => {}} />,
    );
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "thinking");

    voiceState = { kind: "speaking" };
    rerender(
      <VoiceScreen active onClose={() => {}} onReady={() => {}} onListeningChange={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Interrumpir" }));
    expect(press).toHaveBeenCalled();
  });

  it("sin micrófono ni grabación, ofrece escribir en el chat", () => {
    supported = false;
    const { onClose } = renderScreen();
    expect(press).not.toHaveBeenCalled();
    expect(screen.getByText(VOICE_HINT.unsupported)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Escribir en el chat" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/chat");
  });

  it("un error de la voz se dice tal cual", () => {
    voiceState = { kind: "error", message: "No encontré un micrófono." };
    renderScreen();
    expect(screen.getByText("No encontré un micrófono.")).toBeInTheDocument();
  });

  it("fuera de una charla abre una nueva y, si quedó vacía, la borra al salir", () => {
    const { unmount } = renderScreen();
    expect(Object.keys(useChatStore.getState().sessions)).toHaveLength(1);
    unmount();
    expect(Object.keys(useChatStore.getState().sessions)).toHaveLength(0);
  });

  it("en /chat/[id] habla en esa charla y no abre otra", () => {
    const id = useChatStore.getState().createSession("vida");
    mockPathname = `/chat/${id}`;
    const { unmount } = renderScreen();
    expect(Object.keys(useChatStore.getState().sessions)).toEqual([id]);
    unmount();
    expect(useChatStore.getState().sessions[id]).toBeDefined();
  });

  it("al salir corta la toma y la lectura", () => {
    const { rerender } = renderScreen();
    act(() => {
      rerender(
        <VoiceScreen
          active={false}
          onClose={() => {}}
          onReady={() => {}}
          onListeningChange={() => {}}
        />,
      );
    });
    expect(cancel).toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalled();
  });

  it("una charla de voz con algo adentro no se borra y avisa con «Ver»", () => {
    const { unmount } = renderScreen();
    const id = openedSession();
    const chat = useChatStore.getState();
    const question = chat.appendUserMessage(id, "¿Qué tengo hoy?");
    const answer = chat.startAssistantStream(id, question);
    chat.appendStreamDelta(id, answer, "Nada agendado.");
    chat.finishAssistantStream(id, answer, { finishReason: "stop" });
    unmount();
    expect(useChatStore.getState().sessions[id]).toBeDefined();
    expect(toast).toHaveBeenCalledWith(SAVED_TOAST, expect.anything());
    const [, options] = toast.mock.calls[0] as [
      string,
      { action: { label: string; run: () => void } },
    ];
    expect(options.action.label).toBe("Ver");
    options.action.run();
    expect(push).toHaveBeenCalledWith(`/chat/${id}`);
  });

  it("si se cerró con la respuesta en camino, el aviso dice que quedó a medias", () => {
    const { unmount } = renderScreen();
    const id = openedSession();
    const chat = useChatStore.getState();
    chat.startAssistantStream(id, chat.appendUserMessage(id, "¿Qué tengo hoy?"));
    unmount();
    expect(toast).toHaveBeenCalledWith(CUT_TOAST, expect.anything());
  });

  it("al salir por «Escribir en el chat» no hace falta el aviso", () => {
    const { unmount } = renderScreen();
    const id = openedSession();
    useChatStore.getState().appendUserMessage(id, "Hola");
    fireEvent.click(screen.getByRole("button", { name: "Escribir en el chat" }));
    expect(push).toHaveBeenCalledWith(`/chat/${id}`);
    unmount();
    expect(toast).not.toHaveBeenCalled();
  });

  it("una transcripción que llega con la pantalla ya cerrándose se descarta", async () => {
    const { rerender } = renderScreen();
    const id = openedSession();
    act(() => rerender(screenAt(false)));
    await expect(onTranscript?.("Hola Ynara")).resolves.toBeNull();
    expect(useChatStore.getState().messages[id] ?? []).toHaveLength(0);
  });

  it("con manos libres vuelve a escuchar al terminar de hablar, pero no si se la cortó", () => {
    vi.useFakeTimers();
    try {
      handsFree = true;
      voiceState = { kind: "speaking" };
      const { rerender } = renderScreen();
      press.mockReset();
      // Fin natural: vuelve a escuchar sola.
      voiceState = { kind: "idle" };
      rerender(screenAt(true));
      act(() => vi.advanceTimersByTime(400));
      expect(press).toHaveBeenCalledOnce();

      // Cortada: tocar el diamante la calla y no pide otra toma.
      voiceState = { kind: "speaking" };
      rerender(screenAt(true));
      press.mockReset();
      fireEvent.click(screen.getByRole("button", { name: "Interrumpir" }));
      voiceState = { kind: "idle" };
      rerender(screenAt(true));
      act(() => vi.advanceTimersByTime(400));
      expect(press).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
