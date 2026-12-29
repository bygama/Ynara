import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteConversation } from "@/features/chat/conversations";
import { useChatStore } from "@/features/chat/store";

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock("@/features/chat/components/ChatScreen", () => ({ ChatScreen: () => "la charla" }));
vi.mock("@/features/chat/v2/ChatHead", () => ({ ChatHead: () => null }));
vi.mock("@/features/chat/v2/ChatSlots", () => ({ ChatSlots: () => null }));

const { ChatRoute } = await import("./ChatRoute");

beforeEach(() => {
  replace.mockClear();
  useChatStore.getState().reset();
});

describe("ChatRoute (diseño nuevo)", () => {
  it("una charla que no está acá lo dice y ofrece empezar otra, sin sacar a la persona", () => {
    render(<ChatRoute sessionId="no-existe" />);
    expect(
      screen.getByRole("heading", { name: "Esta charla no está en este dispositivo." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Empezar otra charla" })).toHaveAttribute(
      "href",
      "/chat",
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("la que la persona acaba de borrar no dice que falta", () => {
    const id = useChatStore.getState().createSession("vida");
    const { container, rerender } = render(<ChatRoute sessionId={id} />);
    deleteConversation(id);
    rerender(<ChatRoute sessionId={id} />);
    expect(container).toBeEmptyDOMElement();
  });
});
