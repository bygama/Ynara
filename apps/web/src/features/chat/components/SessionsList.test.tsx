import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDraft } from "@/features/chat/drafts";
import { useChatStore } from "@/features/chat/store";
import { DELETE_DESCRIPTION, PIN_LIMIT_NOTE } from "./ConversationSheet";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const { SessionsList } = await import("./SessionsList");

beforeEach(() => {
  push.mockClear();
  useChatStore.getState().reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionsList", () => {
  it("no renderiza nada cuando no hay sesiones", () => {
    const { container } = render(<SessionsList />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lista las sesiones por recencia, con su título, y navega al click", () => {
    vi.setSystemTime(1000);
    const a = useChatStore.getState().createSession("estudio");
    useChatStore.getState().appendUserMessage(a, "tema de estudio");
    vi.setSystemTime(2000);
    const b = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(b, "charla casual");
    useChatStore.getState().appendAssistantMessage(b, { text: "respuesta de Ynara" });

    render(<SessionsList />);
    const texts = screen
      .getAllByRole("button", { name: /^(?!Opciones)/ })
      .map((el) => el.textContent ?? "");
    // b (vida, updatedAt 2000) va primero; a (estudio, 1000) después.
    // El título es lo primero que dijo la persona, no el último mensaje.
    expect(texts[0]).toContain("charla casual");
    expect(texts[0]).not.toContain("respuesta de Ynara");
    expect(texts[1]).toContain("tema de estudio");

    fireEvent.click(screen.getByRole("button", { name: /^charla casual/i }));
    expect(push).toHaveBeenCalledWith(`/chat/${b}`);
  });

  it("una que quedó sin respuesta lo dice en lugar de cuándo", () => {
    vi.setSystemTime(1000);
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    const question = chat.appendUserMessage(id, "hola");
    chat.failAssistantStream(id, chat.startAssistantStream(id, question));
    render(<SessionsList />);
    expect(screen.getByRole("button", { name: /^hola\s*Sin respuesta$/ })).toBeInTheDocument();
  });

  it("muestra 'Conversación vacía' si la sesión no tiene mensajes", () => {
    vi.setSystemTime(1000);
    useChatStore.getState().createSession("memoria");
    render(<SessionsList />);
    expect(screen.getByText("Conversación vacía")).toBeInTheDocument();
  });
});

describe("SessionsList — renombrar, fijar, borrar y días", () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  function conversation(text: string, daysAgo = 0) {
    const id = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(id, text);
    useChatStore.setState((s) => {
      const session = s.sessions[id];
      if (!session) return s;
      return {
        sessions: { ...s.sessions, [id]: { ...session, updatedAt: Date.now() - daysAgo * 864e5 } },
      };
    });
    return id;
  }

  async function openOptions(user: ReturnType<typeof userEvent.setup>, title: string) {
    await user.click(screen.getByRole("button", { name: `Opciones de «${title}»` }));
    return screen.getByRole("dialog");
  }

  it("agrupa por día con su título a la vista", () => {
    conversation("de hoy");
    conversation("de ayer", 1);
    render(<SessionsList />);
    expect(screen.getByRole("list", { name: "Hoy" })).toHaveTextContent("de hoy");
    expect(screen.getByRole("list", { name: "Ayer" })).toHaveTextContent("de ayer");
  });

  it("renombrar cambia el título en el lugar de la fila; Enter lo guarda", async () => {
    const user = userEvent.setup();
    const id = conversation("¿qué cocino hoy?");
    render(<SessionsList />);

    const sheet = await openOptions(user, "¿qué cocino hoy?");
    await user.click(within(sheet).getByRole("button", { name: "Renombrar" }));
    const field = await screen.findByRole("textbox", { name: "Título de la charla" });
    await waitFor(() => expect(field).toHaveFocus());
    await user.clear(field);
    await user.type(field, "Menú de la semana{Enter}");

    expect(useChatStore.getState().sessions[id]?.title).toBe("Menú de la semana");
    expect(screen.getByRole("button", { name: /^Menú de la semana/ })).toBeInTheDocument();
  });

  it("Escape deja el título de antes", async () => {
    const user = userEvent.setup();
    const id = conversation("¿qué cocino hoy?");
    render(<SessionsList />);

    const sheet = await openOptions(user, "¿qué cocino hoy?");
    await user.click(within(sheet).getByRole("button", { name: "Renombrar" }));
    const field = await screen.findByRole("textbox", { name: "Título de la charla" });
    await waitFor(() => expect(field).toHaveFocus());
    await user.type(field, "otra cosa{Escape}");

    expect(useChatStore.getState().sessions[id]?.title).toBeUndefined();
    expect(screen.queryByRole("textbox", { name: "Título de la charla" })).toBeNull();
  });

  it("«Fijar» la lleva a «Fijadas», arriba de todo", async () => {
    const user = userEvent.setup();
    conversation("la reciente");
    conversation("la vieja", 40);
    render(<SessionsList />);

    const sheet = await openOptions(user, "la vieja");
    await user.click(within(sheet).getByRole("button", { name: "Fijar" }));

    const lists = screen.getAllByRole("list");
    expect(lists[0]).toHaveAccessibleName("Fijadas");
    expect(lists[0]).toHaveTextContent("la vieja");
  });

  it("con cinco fijadas, «Fijar» se ve apagado y dice por qué", async () => {
    const user = userEvent.setup();
    for (let i = 0; i < 5; i++) {
      const id = conversation(`fijada ${i}`);
      useChatStore.getState().setSessionPinned(id, true);
    }
    conversation("una más");
    render(<SessionsList />);

    const sheet = await openOptions(user, "una más");
    const pin = within(sheet).getByRole("button", { name: /Fijar/ });
    expect(pin).toHaveAttribute("aria-disabled", "true");
    expect(pin).toHaveAccessibleDescription(PIN_LIMIT_NOTE);
    await user.click(pin);
    expect(screen.getByRole("list", { name: "Fijadas" })).not.toHaveTextContent("una más");
  });

  it("borrar pregunta antes, nombrando la conversación; «Cancelar» no borra", async () => {
    const user = userEvent.setup();
    const id = conversation("la del viaje");
    render(<SessionsList />);

    let sheet = await openOptions(user, "la del viaje");
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    expect(sheet).toHaveAccessibleName("¿Borrar «la del viaje»?");
    expect(sheet).toHaveAccessibleDescription(DELETE_DESCRIPTION);
    // La pregunta abre en la respuesta segura.
    expect(within(sheet).getByRole("button", { name: "Cancelar" })).toHaveFocus();
    await user.click(within(sheet).getByRole("button", { name: "Cancelar" }));
    expect(useChatStore.getState().sessions[id]).toBeDefined();

    sheet = await openOptions(user, "la del viaje");
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    expect(screen.queryByText("la del viaje")).toBeNull();
  });

  it("una conversación con algo escrito sin mandar dice «Borrador» en lugar de cuándo", () => {
    const id = conversation("con borrador");
    conversation("sin borrador");
    saveDraft(id, "algo a medias");
    render(<SessionsList />);
    expect(screen.getByRole("button", { name: /^con borrador.*con un borrador$/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^sin borrador/ })).not.toHaveAccessibleName(
      /borrador$/,
    );
  });
});

describe("SessionsList — foco y teclado", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("después de fijar, el foco queda en el «⋯» de la fila en su grupo nuevo", async () => {
    const user = userEvent.setup();
    const id = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(id, "para fijar");
    render(<SessionsList />);

    await user.click(screen.getByRole("button", { name: "Opciones de «para fijar»" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fijar" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Opciones de «para fijar»" })).toHaveFocus(),
    );
    expect(screen.getByRole("list", { name: "Fijadas" })).toHaveTextContent("para fijar");
  });

  it("renombrar una conversación sin preguntas abre el campo vacío, no con el nombre de relleno", async () => {
    const user = userEvent.setup();
    useChatStore.getState().createSession("vida");
    render(<SessionsList />);

    await user.click(screen.getByRole("button", { name: "Opciones de «Conversación vacía»" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Renombrar" }));
    const field = await screen.findByRole("textbox", { name: "Título de la charla" });
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("placeholder", "Conversación vacía");
  });
});

describe("SessionsList — renombrar en blanco", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("borrar todo el título y confirmar deja el título de antes", async () => {
    const user = userEvent.setup();
    const id = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(id, "la primera pregunta");
    useChatStore.getState().renameSession(id, "Mi título");
    render(<SessionsList />);

    await user.click(screen.getByRole("button", { name: "Opciones de «Mi título»" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Renombrar" }));
    const field = await screen.findByRole("textbox", { name: "Título de la charla" });
    await waitFor(() => expect(field).toHaveFocus());
    await user.clear(field);
    await user.keyboard("{Enter}");

    expect(useChatStore.getState().sessions[id]?.title).toBe("Mi título");
    expect(screen.getByRole("button", { name: /^Mi título/ })).toBeInTheDocument();
  });
});
