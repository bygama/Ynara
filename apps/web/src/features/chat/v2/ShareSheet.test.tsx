import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useChatStore } from "../store";
import { SHARE_FILENAME, ShareSheet } from "./ShareSheet";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

let sessionId = "";
beforeEach(() => {
  useChatStore.getState().reset();
  sessionId = useChatStore.getState().createSession("vida");
  useChatStore.getState().appendUserMessage(sessionId, "Recomendame una serie");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = () =>
  render(
    <ToastProvider>
      <ShareSheet open onClose={() => {}} sessionId={sessionId} />
    </ToastProvider>,
  );
const preview = () => screen.getByRole("region", { name: "Lo que sale" }).textContent;

describe("ShareSheet", () => {
  it("nada sale al abrirla; «Compartir» manda justo lo que se ve", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent: "", share });
    open();
    expect(share).not.toHaveBeenCalled();
    expect(preview()).toContain("Vos: Recomendame una serie");
    fireEvent.click(screen.getByRole("button", { name: "Compartir" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ text: preview() }));
  });

  it("arrepentirse en la hoja del sistema no es un error; una falla sí", async () => {
    const share = vi.fn().mockRejectedValueOnce(new DOMException("", "AbortError"));
    vi.stubGlobal("navigator", { userAgent: "", share });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Compartir" }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    // El aviso, si saliera, tarda en dibujarse: se le da tiempo antes de decir que no está.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(/No pude compartirla/)).not.toBeInTheDocument();
    share.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    fireEvent.click(screen.getByRole("button", { name: "Compartir" }));
    // La región del aviso aparece vacía y se llena después.
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/No pude compartirla/));
  });

  it("sin hoja del sistema queda «Descargar»: un archivo sin el título en el nombre", async () => {
    vi.stubGlobal("navigator", { userAgent: "" });
    let file: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      file = blob;
      return "blob:charla";
    });
    URL.revokeObjectURL = vi.fn();
    let name = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    open();
    expect(screen.queryByRole("button", { name: "Compartir" })).not.toBeInTheDocument();
    const shown = preview();
    fireEvent.click(screen.getByRole("button", { name: "Descargar" }));
    expect(name).toBe(SHARE_FILENAME);
    expect(file?.size).toBe(new Blob([shown ?? ""]).size);
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:charla"));
  });
});
