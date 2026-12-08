import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { HoyEmptyState } = await import("./HoyEmptyState");

beforeEach(() => {
  push.mockClear();
  useUserStore.getState().setInterestedModes([]);
  useActiveModeStore.getState().reset();
  useChatStore.getState().reset();
});

describe("HoyEmptyState", () => {
  it("muestra el estado vacío editorial de Hoy", () => {
    render(<HoyEmptyState />);
    expect(screen.getByRole("heading", { name: /tu día está despejado/i })).toBeInTheDocument();
  });

  it("el CTA abre una conversación nueva en el modo activo", () => {
    useActiveModeStore.getState().setMode("bienestar");
    render(<HoyEmptyState />);
    fireEvent.click(screen.getByRole("button", { name: /hablar con ynara/i }));
    const [session] = Object.values(useChatStore.getState().sessions);
    expect(session?.mode).toBe("bienestar");
    expect(push).toHaveBeenCalledWith(`/chat/${session?.id}`);
  });
});
