import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { useActiveModeStore } from "@/stores/mode";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const { ChatModeButton } = await import("./ChatModeButton");

beforeEach(() => {
  push.mockClear();
  useChatStore.getState().reset();
  useActiveModeStore.getState().reset();
});

describe("ChatModeButton", () => {
  it("abre el picker de modo (arranca cerrado)", () => {
    render(<ChatModeButton mode="estudio" />);
    expect(
      screen.queryByRole("heading", { name: /elegí cómo te acompaño/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Modo Estudio. Cambiar de modo" }));
    expect(screen.getByRole("heading", { name: /elegí cómo te acompaño/i })).toBeInTheDocument();
  });

  it("elegir otro modo arranca una conversación nueva en ese modo y navega", () => {
    render(<ChatModeButton mode="estudio" />);
    fireEvent.click(screen.getByRole("button", { name: /cambiar de modo/i }));
    fireEvent.click(
      screen.getByText("Vida", { exact: true }).closest("button") as HTMLButtonElement,
    );

    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.mode).toBe("vida");
    expect(useActiveModeStore.getState().mode).toBe("vida");
    expect(push).toHaveBeenCalledWith(`/chat/${sessions[0]?.id}`);
  });

  it("con «Automático» dice eso y abre la hoja de la conversación", () => {
    const onOpenModes = vi.fn();
    render(<ChatModeButton mode="vida" requestMode="auto" onOpenModes={onOpenModes} />);
    fireEvent.click(screen.getByRole("button", { name: "Modo Automático. Cambiar de modo" }));
    expect(onOpenModes).toHaveBeenCalledOnce();
  });

  it("toca 44 px: 32 a la vista y el pseudo-elemento 6 px arriba y abajo", () => {
    render(<ChatModeButton mode="vida" />);
    expect(screen.getByRole("button", { name: /cambiar de modo/i })).toHaveClass(
      "h-8",
      "before:-inset-y-1.5",
    );
  });
});
