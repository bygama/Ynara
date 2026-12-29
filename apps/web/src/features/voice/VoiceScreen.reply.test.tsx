import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Action } from "@ynara/shared-schemas";
import { chatPausedCopy } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamOutcome } from "@/features/chat/useChatStream";
import type { UseVoice, VoiceLevel, VoiceState } from "@/features/chat/useVoice";
import { VoiceError } from "@/lib/voice";

/**
 * Lo que la pantalla de voz dice después de un turno: qué hizo (con «Ver» y
 * «Deshacer») y, si no hay nada que leer, por qué.
 */

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/hoy",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@ynara/core/features/profile", () => ({
  useMe: () => ({ data: { preferences: { hands_free: false } } }),
}));
vi.mock("@/components/kit/ToastStack", () => ({ useToast: () => vi.fn() }));

const stream = vi.hoisted(() => ({
  send: null as ((userMessageId: string) => ChatStreamOutcome) | null,
}));
vi.mock("@/features/chat/useChatStream", () => ({
  useChatStream: () => ({
    isStreaming: false,
    cancel: vi.fn(),
    send: async (_body: unknown, userMessageId: string) => stream.send?.(userMessageId),
  }),
}));

let voiceState: VoiceState = { kind: "idle" };
const press = vi.fn();
let onTranscript: ((text: string) => Promise<string | null>) | null = null;
vi.mock("@/features/chat/useVoice", () => ({
  isVoiceSupported: () => true,
  useVoice: (opts: {
    onTranscript: (text: string) => Promise<string | null>;
  }): UseVoice & { level: VoiceLevel } => {
    onTranscript = opts.onTranscript;
    return {
      level: () => null,
      state: voiceState,
      supported: true,
      press,
      cancel: vi.fn(),
      dismiss: vi.fn(),
      speakReply: vi.fn(),
      unlock: vi.fn(),
    };
  },
}));

const { useChatStore } = await import("@/features/chat/store");
const { VoiceScreen, voiceOffCopy } = await import("./VoiceScreen");

function renderScreen() {
  const onClose = vi.fn();
  render(<VoiceScreen active onClose={onClose} onReady={() => {}} onListeningChange={() => {}} />);
  return onClose;
}

/** Un turno hablado que cierra como diga `end`. */
function speak(
  text: string,
  end: (id: string, answer: string) => void,
  finishReason: string | null,
) {
  stream.send = (userMessageId) => {
    const chat = useChatStore.getState();
    const [id] = Object.keys(chat.sessions);
    if (!id) throw new Error("la voz no abrió ninguna charla");
    end(id, chat.startAssistantStream(id, userMessageId));
    return { started: true, finishReason };
  };
  if (!onTranscript) throw new Error("la voz no montó useVoice");
  return onTranscript(text);
}

const chat = () => useChatStore.getState();
const action: Action = {
  id: "a1",
  name: "calendar.create_event",
  arguments: { title: "Dentista" },
  result: { id: "3f0c1a52-8a5e-4a34-9d1b-6d1f0a2b3c4d", created: true },
};

beforeEach(() => {
  voiceState = { kind: "idle" };
  press.mockClear();
  useChatStore.getState().reset();
});

describe("lo que hizo Ynara, en la voz", () => {
  it("se ve con «Deshacer» y con «Ver», que cierra la voz", async () => {
    const onClose = renderScreen();
    await act(async () => {
      const reply = await speak(
        "agendame el dentista",
        (id, answer) => {
          chat().appendStreamDelta(id, answer, "Listo.");
          chat().finishAssistantStream(id, answer, { actions: [action], finishReason: "stop" });
        },
        "stop",
      );
      expect(reply).toBe("Listo.");
    });
    expect(await screen.findByText("Agendado: «Dentista».")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deshacer" })).toBeInTheDocument();
    const see = screen.getByRole("link", { name: "Ver «Dentista»" });
    see.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(see);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("cuando no hay nada que leer, la voz dice por qué", () => {
  it.each<[string, (id: string, answer: string) => void, string | null, string]>([
    [
      "la IA no está disponible",
      (id, answer) => chat().finishAssistantStream(id, answer, { finishReason: "degraded" }),
      "degraded",
      chatPausedCopy(),
    ],
    [
      "se llegó al límite del día",
      (id, answer) => chat().failAssistantStream(id, answer, "daily_limit_reached"),
      null,
      "Llegaste al límite de hoy. Podés seguir mañana.",
    ],
    [
      "la respuesta quedó cortada",
      (id, answer) => {
        chat().appendStreamDelta(id, answer, "Hay tres cosas");
        chat().finishAssistantStream(id, answer, { finishReason: "length" });
      },
      "length",
      "La respuesta quedó cortada.",
    ],
  ])("%s", async (_, end, finishReason, message) => {
    renderScreen();
    let error: unknown;
    await act(async () => {
      error = await speak("hola", end, finishReason).catch((e: unknown) => e);
    });
    expect(error).toBeInstanceOf(VoiceError);
    expect((error as VoiceError).message).toBe(message);
    // Y la pantalla lo muestra con una salida que no lo repite.
    const copy = voiceOffCopy({ kind: "error", message }, true, true);
    expect(copy?.state).toBe(message);
    expect(copy?.hint).not.toBe(message);
  });

  it("si la persona la detuvo, no hay nada que explicar", async () => {
    renderScreen();
    await act(async () => {
      const reply = await speak(
        "hola",
        (id, answer) => {
          chat().appendStreamDelta(id, answer, "Hay tres");
          chat().cancelAssistantStream(id, answer);
        },
        null,
      );
      expect(reply).toBeNull();
    });
  });
});

describe("con el micrófono bloqueado", () => {
  it("dice cómo habilitarlo y «Reintentar» lo vuelve a pedir", async () => {
    voiceState = { kind: "denied" };
    renderScreen();
    press.mockClear();
    expect(screen.getByText(/permití el micrófono/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(press).toHaveBeenCalledOnce();
  });
});
