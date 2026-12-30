import { cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { useActiveModeStore } from "@/stores/mode";
import { type FrameActions, FrameActionsContext } from "./FrameContext";
import { ReminderRedirect, VoiceRedirect } from "./ShortcutRedirect";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeEach(() => {
  router.replace.mockClear();
  useActiveModeStore.getState().reset();
});

describe("los accesos del ícono", () => {
  it("«Hablar» abre la voz y deja la ruta en Hoy", () => {
    const openVoice = vi.fn();
    const actions = { openVoice } as unknown as FrameActions;
    render(
      <FrameActionsContext.Provider value={actions}>
        <VoiceRedirect />
      </FrameActionsContext.Provider>,
    );
    expect(openVoice).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith("/hoy");
  });

  it("«Nuevo recordatorio» deja el comienzo escrito en un modo que los crea, una sola vez", () => {
    useActiveModeStore.setState({ mode: "bienestar", auto: false });
    const before = Object.keys(useChatStore.getState().sessions).length;
    render(
      <StrictMode>
        <ReminderRedirect />
      </StrictMode>,
    );
    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions).toHaveLength(before + 1);
    expect(sessions.at(-1)?.mode).toBe("productividad");
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/chat/${sessions.at(-1)?.id}?q=Recordame%20`);
  });

  it("tocarlo de nuevo sin haber escrito nada vuelve a la misma charla vacía", () => {
    useChatStore.getState().reset();
    render(<ReminderRedirect />);
    cleanup();
    render(<ReminderRedirect />);
    const [first, ...rest] = Object.values(useChatStore.getState().sessions);
    expect(rest).toHaveLength(0);
    expect(router.replace).toHaveBeenLastCalledWith(`/chat/${first?.id}?q=Recordame%20`);

    // Con algo dicho, es otra charla.
    useChatStore.getState().appendUserMessage(first?.id ?? "", "Recordame la luz");
    cleanup();
    render(<ReminderRedirect />);
    expect(Object.keys(useChatStore.getState().sessions)).toHaveLength(2);
  });
});
