import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { qk } from "@ynara/core/query-keys";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../store";
import { ChatSlots } from "./ChatSlots";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
// Qué huecos reclama el Chat: los demás quedan con el ejemplo del marco.
vi.mock("@/components/frame/FrameSlot", () => ({
  FrameSlot: ({ name, children }: { name: string; children: React.ReactNode }) => (
    <div data-testid={name}>{children}</div>
  ),
}));

vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));

const renderSlots = (sessionId?: string, client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <ChatSlots {...(sessionId ? { sessionId } : {})} />
    </QueryClientProvider>,
  );

beforeEach(() => useChatStore.getState().reset());

describe("ChatSlots", () => {
  it("sin charlas ni recuerdos deja la columna con las sugerencias del marco", () => {
    renderSlots();
    expect(screen.queryByTestId("stack")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fan")).not.toBeInTheDocument();
    // El rincón sí: ahí va el compositor.
    expect(screen.getByTestId("corner")).toBeEmptyDOMElement();
  });

  it("con charlas, la pila las cuenta en singular y en plural", () => {
    const chat = useChatStore.getState();
    chat.appendUserMessage(chat.createSession("vida"), "Una sola");
    const two = chat.createSession("vida");
    chat.appendUserMessage(two, "Dos");
    chat.appendUserMessage(two, "Y otra");
    renderSlots();
    expect(screen.getByTestId("stack")).toHaveTextContent("1 mensaje");
    expect(screen.getByTestId("stack")).toHaveTextContent("2 mensajes");
    expect(screen.queryByText("1 mensajes")).not.toBeInTheDocument();
  });

  it("en los recuerdos de la charla, un momento sensible va rotulado y sin su texto", () => {
    const moment = (id: string, summary: string, is_sensitive: boolean) => ({
      status: "found",
      item: { id, summary, is_sensitive, occurred_at: "2026-12-01T12:00:00Z", topics: {} },
    });
    const client = new QueryClient();
    client.setQueryData(qk.memory.ref("episodic", "a"), moment("a", "Hablaron de terapia", true));
    client.setQueryData(qk.memory.ref("episodic", "b"), moment("b", "Planearon el viaje", false));
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    chat.appendUserMessage(id, "Hola");
    const refs = ["a", "b"].map((ref) => ({ layer: "episodic" as const, ref }));
    useChatStore.setState((s) => ({
      messages: {
        ...s.messages,
        [id]: (s.messages[id] ?? []).map((m) => ({ ...m, memoryRefs: refs })),
      },
    }));
    renderSlots(id, client);
    expect(screen.getByTestId("fan")).toHaveTextContent("Un momentoSensible");
    expect(screen.getByTestId("fan")).toHaveTextContent("Planearon el viaje");
    expect(screen.getByTestId("fan")).not.toHaveTextContent("terapia");
  });
});
