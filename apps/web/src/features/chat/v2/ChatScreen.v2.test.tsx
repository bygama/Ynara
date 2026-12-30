import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useBackendSessionStore } from "../backendSessions";
import { useChatStore } from "../store";
import type { UseVoice, VoiceState } from "../useVoice";
import { COMPOSER_LABEL } from "./Composer";

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/chat",
}));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get: () => new Promise(() => {}) },
}));

const voice = vi.hoisted(() => ({
  state: { kind: "idle" } as VoiceState,
  dismiss: vi.fn(),
  speakReply: vi.fn(),
  unlock: vi.fn(),
}));
vi.mock("../useVoice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useVoice")>()),
  useVoice: (): UseVoice => ({
    ...voice,
    supported: true,
    press: vi.fn(),
    cancel: vi.fn(),
  }),
}));
const send = vi.hoisted(() => vi.fn());
vi.mock("../useChatStream", () => ({
  useChatStream: () => ({ isStreaming: false, send, cancel: vi.fn() }),
}));

const { ChatScreen } = await import("../components/ChatScreen");

let sessionId = "";
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  localStorage.clear();
  useChatStore.getState().reset();
  useBackendSessionStore.getState().reset();
  voice.state = { kind: "idle" };
  for (const mock of [voice.dismiss, voice.speakReply, voice.unlock]) mock.mockReset();
  // Como el hook: pedir la lectura ya la deja sonando.
  voice.speakReply.mockImplementation(() => {
    voice.state = { kind: "speaking" };
  });
  send.mockReset().mockResolvedValue({ started: true, finishReason: "stop" });
  sessionId = useChatStore.getState().createSession("vida");
  document.title = "Charla — Ynara";
});

const screenOf = () => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <ChatScreen sessionId={sessionId} />
    </ToastProvider>
  </QueryClientProvider>
);

/** Una pregunta con su respuesta cerrada; devuelve el id de la pregunta. */
function turn(question: string, reply: string): string {
  const chat = useChatStore.getState();
  const asked = chat.appendUserMessage(sessionId, question);
  chat.setMessageStatus(sessionId, asked, "done");
  const answer = chat.startAssistantStream(sessionId, asked);
  chat.appendStreamDelta(sessionId, answer, reply);
  chat.finishAssistantStream(sessionId, answer, { finishReason: "stop" });
  return asked;
}

describe("ChatScreen (diseño nuevo)", () => {
  it("el título de la pestaña es el de la charla, la sigue y se va con ella", () => {
    turn("Recomendame una serie", "Va.");
    const { unmount } = render(screenOf());
    expect(document.title).toBe("Recomendame una serie — Ynara");
    act(() => useChatStore.getState().renameSession(sessionId, "Series"));
    expect(document.title).toBe("Series — Ynara");
    unmount();
    expect(document.title).toBe("Charla — Ynara");
  });

  it("«Escuchar» lee esa respuesta a pedido; tocarlo mientras suena la para", () => {
    turn("Hola", "Te **escucho**.");
    render(screenOf());
    fireEvent.click(screen.getByRole("button", { name: "Escuchar la respuesta" }));
    expect(voice.unlock).toHaveBeenCalledOnce();
    expect(voice.speakReply).toHaveBeenCalledWith("Te **escucho**.", { asked: true });

    voice.dismiss.mockClear();
    // Está también en la franja de «Leyendo…»; acá, el del pie de la respuesta.
    const answer = document.querySelector<HTMLElement>("[data-message]:last-child");
    fireEvent.click(
      within(answer as HTMLElement).getByRole("button", { name: "Parar la lectura" }),
    );
    expect(voice.dismiss).toHaveBeenCalledOnce();
    expect(voice.speakReply).toHaveBeenCalledOnce();
  });

  it("«Más corta» sale del menú de «Repetir» con el teclado y manda la misma pregunta", async () => {
    const asked = turn("¿Qué hago hoy?", "Muchas cosas.");
    render(screenOf());
    const more = screen.getByRole("button", { name: "Repetir de otra forma" });
    more.focus();
    fireEvent.keyDown(more, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Más corta" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(more).toHaveFocus();

    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Más corta" }));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "¿Qué hago hoy?", instruction: "shorter" }),
      asked,
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: COMPOSER_LABEL })).toHaveFocus(),
    );
  });

  it("si después suena otra lectura, el pie de la anterior no dice que es la suya", () => {
    turn("Hola", "La primera.");
    const { rerender } = render(screenOf());
    fireEvent.click(screen.getByRole("button", { name: "Escuchar la respuesta" }));
    for (const kind of ["idle", "speaking"] as const) {
      voice.state = { kind };
      rerender(screenOf());
    }
    expect(screen.getByRole("button", { name: "Escuchar la respuesta" })).toBeInTheDocument();
  });

  it("el atajo de copiar se lleva la respuesta sin la sintaxis", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent: "", onLine: true, clipboard: { writeText } });
    turn("Hola", "Te **escucho**.");
    render(screenOf());
    fireEvent.keyDown(document.body, { key: "F", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Te escucho."));
    vi.unstubAllGlobals();
  });

  it("la sugerencia que agenda completa el campo y pasa la charla a su modo; no la manda", () => {
    render(screenOf());
    fireEvent.click(screen.getByRole("button", { name: /Agendame el dentista/ }));
    expect(screen.getByRole("textbox", { name: COMPOSER_LABEL })).toHaveValue(
      "Agendame el dentista mañana a las 19",
    );
    expect(send).not.toHaveBeenCalled();
    expect(useChatStore.getState().sessions[sessionId]?.requestMode).toBe("productividad");
    fireEvent.click(screen.getByRole("button", { name: /Recomendame una serie/ }));
    expect(send).toHaveBeenCalledOnce();
  });

  it("«Reintentar» con la IA ausente manda la misma pregunta, sin repetirla en el hilo", async () => {
    const chat = useChatStore.getState();
    const asked = chat.appendUserMessage(sessionId, "¿Qué hago hoy?");
    const answer = chat.startAssistantStream(sessionId, asked);
    chat.finishAssistantStream(sessionId, answer, { finishReason: "degraded" });
    render(screenOf());
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0]).toMatchObject({ text: "¿Qué hago hoy?" });
    const questions = useChatStore.getState().messages[sessionId]?.filter((m) => m.role === "user");
    expect(questions).toHaveLength(1);
  });

  it("dentro de una charla la pista del campo es corta", () => {
    render(screenOf());
    expect(screen.getByRole("textbox", { name: COMPOSER_LABEL })).toHaveAttribute(
      "placeholder",
      "Escribí…",
    );
  });
});
