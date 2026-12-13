import { act, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOAST_ACTION_LIFE_MS, ToastProvider } from "@/components/kit/ToastStack";
import { useDeferredDelete } from "./useDeferredDelete";

const wrapper = ({ children }: { children: ReactNode }) => (
  <ToastProvider>{children}</ToastProvider>
);
const texts = { done: "Borrado.", failed: "No pude." };

afterEach(() => {
  vi.useRealTimers();
});

describe("useDeferredDelete", () => {
  it("oculta al instante y borra recién cuando vence el aviso", async () => {
    vi.useFakeTimers();
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    expect(result.current.hidden.has("a")).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(remove).toHaveBeenCalledWith({ id: "a" });
  });

  it("borrar otro saca el pendiente anterior; salir de la pantalla también", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    act(() => result.current.start({ id: "b" }));
    expect(remove).toHaveBeenCalledWith({ id: "a" });
    unmount();
    expect(remove).toHaveBeenCalledWith({ id: "b" });
  });

  it("si el borrado falla, el ítem vuelve", async () => {
    const remove = vi.fn().mockRejectedValue(new Error("x"));
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    await act(async () => {
      result.current.start({ id: "b" });
    });
    expect(result.current.hidden.has("a")).toBe(false);
    expect(result.current.hidden.has("b")).toBe(true);
  });

  it("ocultar la pestaña o cerrarla (pagehide) saca el borrado al servidor", () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(remove).toHaveBeenCalledWith({ id: "a" });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });

    act(() => result.current.start({ id: "b" }));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(remove).toHaveBeenCalledWith({ id: "b" });
  });

  it("deshacer después de que el borrado salió no hace nada", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    const undo = screen.getByRole("button", { name: "Deshacer" });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await act(async () => {});
    // El aviso ya está saliendo; si su «Deshacer» llega igual, no revive ni repite nada.
    act(() => undo.click());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(result.current.hidden.has("a")).toBe(false);
  });

  it("comportamiento actual (ver PR del kit: onExpire): con el aviso pausado, el borrado sale igual a su hora", async () => {
    vi.useFakeTimers();
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    const toast = document.querySelector(".y-toast");
    expect(toast).not.toBeNull();
    // Puntero encima: el aviso pausa su filete de tiempo…
    act(() => {
      toast?.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
      toast?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    // …pero el timer del borrado no: al vencer, el DELETE sale y el aviso se va.
    await act(async () => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(remove).toHaveBeenCalledWith({ id: "a" });
  });
});
