import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteConversation } from "@/features/chat/conversations";
import { useChatStore } from "@/features/chat/store";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock("@/features/chat/components/ChatScreen", () => ({ ChatScreen: () => null }));

const { ChatRoute } = await import("./ChatRoute");

beforeEach(() => {
  replace.mockClear();
  useChatStore.getState().reset();
});

describe("ChatRoute", () => {
  it("una conversación que no existe manda a Hoy con «no encontrada»", () => {
    render(<ChatRoute sessionId="no-existe" />);
    expect(replace).toHaveBeenCalledWith("/hoy?notfound=chat");
  });

  it("una conversación que la persona acaba de borrar no manda a Hoy", () => {
    const id = useChatStore.getState().createSession("vida");
    const { rerender } = render(<ChatRoute sessionId={id} />);
    deleteConversation(id);
    rerender(<ChatRoute sessionId={id} />);
    expect(replace).not.toHaveBeenCalled();
  });
});
