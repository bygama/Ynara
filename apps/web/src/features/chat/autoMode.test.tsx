import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { AutoModeFlag, useAutoModeStore, useNewChatMode } from "./autoMode";
import { useChatStore } from "./store";

const getModes = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/modes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/features/modes")>()),
  getModes,
}));

function renderFlag() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AutoModeFlag />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useAutoModeStore.setState({ enabled: false });
  useActiveModeStore.getState().reset();
  useUserStore.getState().setInterestedModes([]);
});

describe("AutoModeFlag", () => {
  it("prende el flag cuando el backend ofrece «Automático»", async () => {
    getModes.mockResolvedValue({ modes: [], auto_mode_enabled: true });
    renderFlag();
    await waitFor(() => expect(useAutoModeStore.getState().enabled).toBe(true));
  });

  it("si el pedido falla, queda apagado", async () => {
    getModes.mockRejectedValue(new Error("offline"));
    renderFlag();
    await waitFor(() => expect(getModes).toHaveBeenCalled());
    expect(useAutoModeStore.getState().enabled).toBe(false);
  });

  it("montado, el historial sigue lo que escribe otra pestaña; desmontado, no", () => {
    getModes.mockResolvedValue({ modes: [], auto_mode_enabled: false });
    const mine = useChatStore.getState().createSession("vida");
    const fromOtherTab = (id: string) => {
      const saved = JSON.parse(localStorage.getItem("ynara.chats") ?? "");
      saved.state.sessions[id] = { ...saved.state.sessions[mine], id };
      localStorage.setItem("ynara.chats", JSON.stringify(saved));
      window.dispatchEvent(new StorageEvent("storage", { key: "ynara.chats" }));
    };
    const { unmount } = renderFlag();
    fromOtherTab("otra");
    expect(useChatStore.getState().sessions.otra).toBeDefined();

    unmount();
    fromOtherTab("tercera");
    expect(useChatStore.getState().sessions.tercera).toBeUndefined();
    useChatStore.getState().reset();
  });
});

describe("useNewChatMode", () => {
  it("«Automático» solo con el flag prendido y sin un modo elegido", () => {
    const { result, rerender } = renderHook(() => useNewChatMode());
    expect(result.current).toBe("productividad");

    useAutoModeStore.setState({ enabled: true });
    rerender();
    expect(result.current).toBe("auto");

    useActiveModeStore.getState().setMode("estudio");
    rerender();
    expect(result.current).toBe("estudio");
  });
});
