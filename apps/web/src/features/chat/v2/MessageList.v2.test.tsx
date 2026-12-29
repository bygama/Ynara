import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jumpToMessage, useMessageJump } from "../messageJump";
import type { ChatUiMessage } from "../store";
import { TOUCH } from "../useTouch";

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { MessageList } = await import("../components/MessageList");
const { EDIT_LOCKED } = await import("../components/QuestionBubble");

const AT = new Date(2026, 11, 29, 9, 5).getTime();
const question = (over: Partial<ChatUiMessage> = {}): ChatUiMessage => ({
  id: "q",
  role: "user",
  text: "Agendame el dentista",
  status: "done",
  at: AT,
  ...over,
});
const answer = (over: Partial<ChatUiMessage> = {}): ChatUiMessage => ({
  id: "a",
  role: "assistant",
  text: "Te espero **mañana**.",
  status: "done",
  at: AT + 60_000,
  ...over,
});

function renderList(
  messages: ChatUiMessage[],
  props: Partial<ComponentProps<typeof MessageList>> = {},
) {
  return render(<MessageList messages={messages} mode="vida" onRetry={vi.fn()} {...props} />);
}

const writeText = vi.fn();
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  writeText.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText }, userAgent: "" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("el hilo en el diseño nuevo", () => {
  it("cada mensaje dice a qué hora fue", () => {
    renderList([question(), answer()]);
    expect(screen.getByText("09:05")).toBeInTheDocument();
    expect(screen.getByText("09:06")).toBeInTheDocument();
  });

  it("«Copiar» se lleva la respuesta sin la sintaxis", async () => {
    renderList([question(), answer()]);
    fireEvent.click(screen.getByRole("button", { name: "Copiar la respuesta" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Te espero mañana."));
  });

  it("un bloque de código tiene su «Copiar», con el código y nada más", async () => {
    renderList([question(), answer({ text: "Probá:\n\n```sh\nnpm test\n```\n\nListo." })]);
    fireEvent.click(screen.getByRole("button", { name: "Copiar el código" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("npm test"));
  });

  it("«Escuchar» pide esa respuesta; mientras suena, el botón la para", () => {
    const toggle = vi.fn();
    const messages = [question(), answer()];
    const { rerender } = renderList(messages, { listen: { id: null, toggle } });
    fireEvent.click(screen.getByRole("button", { name: "Escuchar la respuesta" }));
    expect(toggle).toHaveBeenCalledWith(messages[1]);
    rerender(
      <MessageList
        messages={messages}
        mode="vida"
        onRetry={vi.fn()}
        listen={{ id: "a", toggle }}
      />,
    );
    expect(screen.getByRole("button", { name: "Parar la lectura" })).toBeInTheDocument();
  });

  it("una respuesta que es solo código no ofrece escucharla", () => {
    renderList([question(), answer({ text: "```sh\nnpm test\n```" })], {
      listen: { id: null, toggle: vi.fn() },
    });
    expect(screen.queryByRole("button", { name: "Escuchar la respuesta" })).toBeNull();
  });

  it("si la IA no estaba, «Reintentar» vuelve a mandar la pregunta", () => {
    const onRegenerate = vi.fn();
    renderList([question(), answer({ text: "", status: "degraded" })], { onRegenerate });
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(onRegenerate).toHaveBeenCalledWith();
  });

  it("si Ynara ya hizo algo, «Editar» dice por qué no y ofrece usarla de nuevo", async () => {
    const onReuse = vi.fn();
    const onEdit = vi.fn();
    const acted = answer({
      actions: [{ id: "1", name: "calendar.create", arguments: {}, result: { created: true } }],
    });
    renderList([question(), acted], { onEdit, onReuse });
    expect(screen.queryByText(EDIT_LOCKED)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    const reuse = screen.getByRole("button", { name: "Usar como mensaje nuevo" });
    expect(reuse).toHaveAccessibleDescription(EDIT_LOCKED);
    await waitFor(() => expect(reuse).toHaveFocus());
    fireEvent.click(reuse);
    expect(onReuse).toHaveBeenCalledWith("Agendame el dentista");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("↑ sobre una pregunta que no se puede editar también lo explica", async () => {
    const acted = answer({
      actions: [{ id: "1", name: "calendar.create", arguments: {}, result: { created: true } }],
    });
    const props = { mode: "vida", onRetry: vi.fn(), onEdit: vi.fn(), onReuse: vi.fn() } as const;
    const messages = [question(), acted];
    const { rerender } = render(<MessageList messages={messages} {...props} />);
    rerender(
      <MessageList messages={messages} {...props} editRequest={{ messageId: "q", nonce: 1 }} />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Usar como mensaje nuevo" })).toHaveFocus(),
    );
  });

  it("al editar en táctil, Enter baja de renglón y se manda con «Enviar»", () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...real(query),
      matches: query === TOUCH,
    })) as typeof window.matchMedia;
    const onEdit = vi.fn();
    renderList([question(), answer()], { onEdit });
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "otra cosa" } });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar la pregunta editada" }));
    expect(onEdit).toHaveBeenCalledWith("q", "otra cosa");
    window.matchMedia = real;
  });

  it("sin acciones de Ynara, «Editar» abre el campo", () => {
    renderList([question(), answer()], { onEdit: vi.fn(), onReuse: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    expect(screen.getByRole("textbox")).toHaveValue("Agendame el dentista");
  });

  it("al llegar a los 100 mensajes avisa que los de antes se van", () => {
    const many = Array.from({ length: 100 }, (_, i) => question({ id: `q${i}` }));
    const { unmount } = renderList(many.slice(1));
    expect(screen.queryByText(/se guardan los últimos 100/)).not.toBeInTheDocument();
    unmount();
    renderList(many);
    expect(screen.getByText(/se guardan los últimos 100/)).toBeInTheDocument();
  });

  it("un resultado de la búsqueda lleva a su mensaje, lo marca y le deja el foco, una vez", async () => {
    function Thread() {
      const [messages] = useState([question(), answer()]);
      const jump = useMessageJump("s1");
      return <MessageList messages={messages} mode="vida" onRetry={vi.fn()} jump={jump} />;
    }
    const { container, unmount } = render(<Thread />);
    act(() => jumpToMessage({ sessionId: "s1", messageId: "a" }));
    const target = container.querySelector<HTMLElement>('[data-message="a"]');
    await waitFor(() => expect(target).toHaveFocus());
    expect(target).toHaveAttribute("data-found");
    expect(within(target as HTMLElement).getByText("mañana")).toBeInTheDocument();
    unmount();

    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    render(<Thread />);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
});
