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

  it("muestra los recuerdos más cercanos de la última respuesta, con los hechos adelante", () => {
    const moment = (id: string) => ({
      status: "found",
      item: {
        id,
        summary: `Momento ${id}`,
        is_sensitive: false,
        occurred_at: "2026-12-01T12:00:00Z",
        topics: {},
      },
    });
    const client = new QueryClient();
    const ids = ["1", "2", "3", "4", "5", "6", "7", "8", "viejo"];
    for (const id of ids) client.setQueryData(qk.memory.ref("episodic", id), moment(id));
    client.setQueryData(qk.memory.ref("semantic", "h"), {
      status: "found",
      item: { id: "h", content: "Vive en Palermo", created_at: "2026-12-01T12:00:00Z" },
    });
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    chat.appendUserMessage(id, "Antes");
    chat.appendUserMessage(id, "Ahora");
    const episodic = (ref: string) => ({ layer: "episodic" as const, ref });
    const last = [
      { layer: "semantic" as const, ref: "h" },
      ...ids.slice(0, 8).map(episodic),
      { layer: "procedural" as const, ref: "tono" },
    ];
    useChatStore.setState((s) => ({
      messages: {
        ...s.messages,
        [id]: (s.messages[id] ?? []).map((m, i) => ({
          ...m,
          memoryRefs: i === 0 ? [episodic("viejo")] : last,
        })),
      },
    }));
    renderSlots(id, client);
    const fan = screen.getByTestId("fan");
    for (const text of ["Vive en Palermo", "Momento 1", "Momento 2", "Momento 3"]) {
      expect(fan).toHaveTextContent(text);
    }
    expect(fan).not.toHaveTextContent("Momento 4");
    expect(fan).not.toHaveTextContent("Momento viejo");
  });
});
