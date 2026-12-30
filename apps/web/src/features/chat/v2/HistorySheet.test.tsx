import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TOAST_ACTION_LIFE_MS, ToastProvider } from "@/components/kit/ToastStack";
import { saveDraft } from "../drafts";
import { useMessageJump } from "../messageJump";
import { useChatStore } from "../store";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// La foto de cada borrado, para ver qué hace el aviso con ella.
const made: { undo: () => void; forget: () => void }[] = [];
vi.mock("./deleteWithUndo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./deleteWithUndo")>();
  return {
    ...actual,
    deleteWithUndo: (id: string) => {
      const real = actual.deleteWithUndo(id);
      const spied = { undo: vi.fn(real.undo), forget: vi.fn(real.forget) };
      made.push(spied);
      return spied;
    },
  };
});

const { HistorySheet } = await import("./HistorySheet");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  made.length = 0;
  useChatStore.getState().reset();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Una charla con algo adentro, borrada desde el historial. */
function deleteFromHistory(): { id: string; undo: HTMLButtonElement } {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  chat.appendUserMessage(id, "Recomendame una serie");
  render(
    <ToastProvider>
      <HistorySheet open onClose={() => {}} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Borrar «Recomendame una serie»" }));
  expect(useChatStore.getState().sessions[id]).toBeUndefined();
  return { id, undo: screen.getByRole("button", { name: "Deshacer" }) as HTMLButtonElement };
}

it("una charla que falló con la persona en otra pantalla lo dice en su fila", () => {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  const question = chat.appendUserMessage(id, "Recomendame una serie");
  chat.failAssistantStream(id, chat.startAssistantStream(id, question), "rate_limited");
  render(<HistorySheet open onClose={() => {}} />);
  expect(screen.getByRole("link", { name: /Recomendame una serie/ })).toHaveTextContent(
    "Sin respuesta",
  );
});

describe("HistorySheet: borrar con deshacer", () => {
  it("mientras dura el aviso, «Deshacer» trae la charla", () => {
    const { id, undo } = deleteFromHistory();
    fireEvent.click(undo);
    expect(useChatStore.getState().sessions[id]).toBeDefined();
  });

  it("vencido el aviso (`onExpire`), la charla ya no vuelve", () => {
    const { id, undo } = deleteFromHistory();
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS + 1000);
    });
    // Al vencer, el aviso suelta la foto (`onExpire: forget`): ni su botón ni un
    // `undo` tardío traen la charla.
    expect(made[0]?.forget).toHaveBeenCalledOnce();
    fireEvent.click(undo);
    made[0]?.undo();
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
  });
});

/** Una charla guardada con esa pregunta. */
function savedChat(text: string): string {
  const chat = useChatStore.getState();
  const id = chat.createSession("vida");
  chat.appendUserMessage(id, text);
  return id;
}

function openHistory(currentId?: string) {
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <HistorySheet open onClose={onClose} currentId={currentId} />
    </ToastProvider>,
  );
  return { onClose };
}

describe("HistorySheet: buscar", () => {
  const search = (text: string) =>
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar en tus charlas" }), {
      target: { value: text },
    });

  it("tocar un resultado abre la charla en ese mensaje, sin texto en la dirección", () => {
    savedChat("Recomendame una serie");
    const id = savedChat("¿Qué película veo?");
    const messageId = useChatStore.getState().messages[id]?.[0]?.id;
    const { onClose } = openHistory();
    search("pelicula");
    expect(screen.getByText("1 charla encontrada")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Borrar/ })).not.toBeInTheDocument();
    const hit = screen.getByRole("link", { name: /película/ });
    expect(hit).toHaveAttribute("href", `/chat/${id}`);
    expect(within(hit).getByText("película").tagName).toBe("MARK");
    hit.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(hit);
    expect(onClose).toHaveBeenCalledOnce();
    expect(renderHook(() => useMessageJump(id)).result.current).toEqual({
      sessionId: id,
      messageId,
    });
  });

  it("sin resultados lo dice; Escape borra lo buscado y vuelve la lista", () => {
    savedChat("Recomendame una serie");
    savedChat("Hoy no doy más");
    const { onClose } = openHistory();
    search("dentista");
    expect(screen.getByText("No encontré «dentista»")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Borrar la búsqueda" }));
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.getByRole("link", { name: /Recomendame una serie/ })).toBeInTheDocument();
    search("dentista");
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.getByRole("link", { name: /Recomendame una serie/ })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("con una sola charla no hay nada que buscar", () => {
    savedChat("Recomendame una serie");
    openHistory();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});

describe("HistorySheet: opciones de una charla", () => {
  const options = (title: string) =>
    fireEvent.click(screen.getByRole("button", { name: `Opciones de «${title}»` }));
  const choose = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));

  it("cambiarle el nombre", () => {
    const id = savedChat("Recomendame una serie");
    openHistory();
    options("Recomendame una serie");
    choose("Cambiar el nombre");
    const field = screen.getByRole("textbox", { name: "Título de la charla" });
    fireEvent.change(field, { target: { value: "Series" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useChatStore.getState().sessions[id]?.title).toBe("Series");
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.getByRole("link", { name: /^Series/ })).toHaveFocus();
  });

  it("fijarla la sube a «Fijadas» y se puede soltar", () => {
    const id = savedChat("Recomendame una serie");
    // Otra más reciente: al fijar y al soltar, la fila cambia de lugar.
    vi.advanceTimersByTime(1000);
    savedChat("Hoy no doy más");
    const options = (title: string) => {
      const button = screen.getByRole("button", { name: `Opciones de «${title}»` });
      act(() => button.focus());
      fireEvent.click(button);
    };
    const keepsFocus = () => {
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(
        screen.getByRole("button", { name: "Opciones de «Recomendame una serie»" }),
      ).toHaveFocus();
    };
    openHistory();
    options("Recomendame una serie");
    choose("Fijar arriba");
    expect(useChatStore.getState().sessions[id]?.pinned).toBe(true);
    expect(screen.getByRole("heading", { name: "Fijadas" })).toBeInTheDocument();
    keepsFocus();
    options("Recomendame una serie");
    choose("Dejar de fijar");
    expect(useChatStore.getState().sessions[id]?.pinned).toBeFalsy();
    keepsFocus();
  });

  it("con cinco fijadas dice por qué no se puede otra", () => {
    for (let i = 0; i < 5; i += 1) {
      useChatStore.getState().setSessionPinned(savedChat(`Fijada ${i}`), true);
    }
    const id = savedChat("Una más");
    openHistory();
    options("Una más");
    const pin = screen.getByRole("menuitem", { name: /^Fijar arriba/ });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(pin).toHaveFocus();
    expect(pin).toHaveAttribute("aria-disabled", "true");
    expect(pin).toHaveTextContent("Ya tenés 5 fijadas. Sacá una para fijar esta.");
    fireEvent.click(pin);
    expect(useChatStore.getState().sessions[id]?.pinned).toBeFalsy();
  });

  it("con el clic derecho en la fila salen las mismas", () => {
    savedChat("Recomendame una serie");
    openHistory();
    options("Recomendame una serie");
    const same = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(same).toEqual(["Cambiar el nombre ", "Fijar arriba ", "Compartir ", "Borrar "]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const row = screen.getByRole("link", { name: /Recomendame una serie/ });
    fireEvent.contextMenu(row, { button: 2 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(same);
  });

  it("compartirla muestra lo que sale, sin abrir la charla", () => {
    savedChat("Hoy no doy más");
    savedChat("Recomendame una serie");
    const { onClose } = openHistory();
    options("Hoy no doy más");
    choose("Compartir");
    const sheet = screen.getByRole("dialog", { name: "Compartir la charla" });
    expect(within(sheet).getByRole("region", { name: "Lo que sale" })).toHaveTextContent(
      "Vos: Hoy no doy más",
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Cerrar" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("borrarla la saca con su nombre a la vista y pasa el foco a la que sigue", () => {
    savedChat("Hoy no doy más");
    vi.advanceTimersByTime(1000);
    const id = savedChat("Recomendame una serie");
    openHistory();
    options("Recomendame una serie");
    choose("Borrar");
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    // Se está yendo: todavía se ve, pero ya no responde.
    expect(document.querySelector("li[inert]")).toHaveTextContent("Recomendame una serie");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(document.querySelector("li[inert]")).toBeNull();
    expect(screen.getByRole("link", { name: /Hoy no doy más/ })).toHaveFocus();
  });

  it("si lo que sigue es otro grupo, el foco va a su primera charla y no se pierde", () => {
    savedChat("Hoy no doy más");
    useChatStore.getState().setSessionPinned(savedChat("Recomendame una serie"), true);
    openHistory();
    options("Recomendame una serie");
    choose("Borrar");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole("link", { name: /Hoy no doy más/ })).toHaveFocus();
  });

  it("en el celular, el aviso de borrar no se va con la hoja del menú", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(max-width: 40rem)",
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    savedChat("Hoy no doy más");
    const id = savedChat("Recomendame una serie");
    openHistory();
    options("Recomendame una serie");
    await act(() => vi.advanceTimersByTimeAsync(50));
    choose("Borrar");
    // La hoja del menú se está yendo: la charla espera a que termine.
    expect(useChatStore.getState().sessions[id]).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(useChatStore.getState().sessions[id]).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(useChatStore.getState().sessions[id]).toBeDefined();
  });
});

describe("HistorySheet: lo que avisa", () => {
  it("marca la charla con algo escrito y sin mandar", () => {
    const id = savedChat("Recomendame una serie");
    saveDraft(id, "y otra cosa");
    openHistory();
    expect(screen.getByRole("link", { name: /Borrador/ })).toHaveAttribute("href", `/chat/${id}`);
  });

  it("cerca del tope dice cuántas charlas y mensajes se guardan; lejos, no", () => {
    for (let i = 0; i < 24; i += 1) savedChat(`Charla ${i}`);
    const { unmount } = render(<HistorySheet open onClose={() => {}} />, {
      wrapper: ToastProvider,
    });
    expect(screen.queryByText(/30 charlas más recientes/)).not.toBeInTheDocument();
    unmount();
    savedChat("La 25");
    openHistory();
    expect(screen.getByText(/30 charlas más recientes/)).toHaveTextContent("100 mensajes");
  });

  it("sin charlas, se puede empezar una", () => {
    openHistory();
    expect(screen.getByRole("link", { name: "Empezar una charla" })).toHaveAttribute(
      "href",
      "/chat",
    );
  });
});
