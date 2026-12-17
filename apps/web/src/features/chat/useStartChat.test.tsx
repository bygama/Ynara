import { renderHook } from "@testing-library/react";
import { chatTurnTarget } from "@ynara/core/features/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { useAutoModeStore } from "./autoMode";
import { useChatStore } from "./store";
import {
  FIRST_MESSAGE_TTL_MS,
  queueFirstMessage,
  takeFirstMessage,
  useStartChat,
} from "./useStartChat";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

function start(mode: Parameters<ReturnType<typeof useStartChat>>[0]) {
  const { result } = renderHook(() => useStartChat());
  result.current(mode);
  const url = push.mock.lastCall?.[0] as string;
  const id = url.replace("/chat/", "");
  return useChatStore.getState().sessions[id];
}

beforeEach(() => {
  push.mockReset();
  useChatStore.setState({ sessions: {}, messages: {} });
  useAutoModeStore.setState({ enabled: false });
  useActiveModeStore.getState().reset();
  useUserStore.getState().setInterestedModes([]);
});

describe("useStartChat", () => {
  it("con `pinned`, el modo dado queda fijo aunque la persona prefiera «Automático»", () => {
    useAutoModeStore.setState({ enabled: true });
    const { result } = renderHook(() => useStartChat());
    result.current("productividad", "Cumplo años el ", { pinned: true });
    const id =
      String(push.mock.lastCall?.[0])
        .replace(/^\/chat\//, "")
        .split("?")[0] ?? "";
    const session = useChatStore.getState().sessions[id];
    expect(session).toMatchObject({ mode: "productividad" });
    expect(session?.requestMode).toBeUndefined();
    if (!session) throw new Error("sin sesión");
    expect(chatTurnTarget(session, null, { autoEnabled: true })).toEqual({
      mode: "productividad",
      session_id: null,
    });
  });

  it("un comienzo de frase llega al campo con su espacio final, sin mandarse", () => {
    const { result } = renderHook(() => useStartChat());
    result.current("productividad", "  Cumplo años el ");
    expect(push.mock.lastCall?.[0]).toMatch(/^\/chat\/[^?]+\?q=Cumplo%20a%C3%B1os%20el%20$/);
  });

  it("una conversación que arranca en el modo de un pedido sale en «Automático», teñida por ese modo", () => {
    useAutoModeStore.setState({ enabled: true });
    const session = start("estudio");
    expect(session).toMatchObject({ mode: "estudio", requestMode: "auto" });
  });

  it("antes de saber si el backend ofrece «Automático», la conversación queda en «Automático» igual", () => {
    // El primer ingreso arranca con el flag apagado hasta que llega el
    // catálogo: la conversación que se abre en ese rato no queda fija.
    const session = start("productividad");
    expect(session).toMatchObject({ mode: "productividad", requestMode: "auto" });
  });

  it("si la persona eligió un modo, la conversación sale en ese modo", () => {
    useAutoModeStore.setState({ enabled: true });
    useActiveModeStore.getState().setMode("vida");
    const session = start("estudio");
    expect(session?.requestMode).toBeUndefined();
    expect(session?.mode).toBe("estudio");
  });

  it("si el backend no ofrece «Automático», el turno sale en el modo de la sesión", () => {
    const session = start("estudio");
    if (!session) throw new Error("sin sesión");
    expect(chatTurnTarget(session, null, { autoEnabled: false })).toEqual({
      mode: "estudio",
      session_id: null,
    });
  });
});

describe("takeFirstMessage", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("entrega el mensaje una sola vez", () => {
    queueFirstMessage("s1", "hola");
    expect(takeFirstMessage("s1")).toBe("hola");
    expect(takeFirstMessage("s1")).toBeUndefined();
  });

  it("no entrega un mensaje vencido y lo saca de la cola", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    queueFirstMessage("s2", "hola");
    vi.setSystemTime(Date.now() + FIRST_MESSAGE_TTL_MS + 1);
    expect(takeFirstMessage("s2")).toBeUndefined();
  });
});
