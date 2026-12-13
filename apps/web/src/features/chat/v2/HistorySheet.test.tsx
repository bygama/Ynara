import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TOAST_ACTION_LIFE_MS, ToastProvider } from "@/components/kit/ToastStack";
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
});

afterEach(() => {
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
