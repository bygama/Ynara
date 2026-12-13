import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TOAST_ACTION_LIFE_MS,
  TOAST_STACK,
  ToastProvider,
  useToast,
} from "@/components/kit/ToastStack";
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

  it("con el puntero encima del aviso, el borrado espera: sale recién cuando el aviso vence", async () => {
    vi.useFakeTimers();
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    const toast = document.querySelector(".y-toast");
    expect(toast).not.toBeNull();
    // Puntero encima: el aviso pausa su reloj (`onExpire` del kit) y el borrado con él.
    act(() => {
      if (toast) fireEvent.pointerEnter(toast);
    });
    await act(async () => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(remove).not.toHaveBeenCalled();
    // Sale el puntero: el reloj sigue desde donde quedó y, al vencer, sale el DELETE.
    act(() => {
      if (toast) fireEvent.pointerLeave(toast);
    });
    await act(async () => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(remove).toHaveBeenCalledWith({ id: "a" });
  });

  it("sin ToastProvider avisa en desarrollo (sin datos del ítem); con él, no", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const remove = vi.fn().mockResolvedValue(undefined);
    const bare = renderHook(() => useDeferredDelete(remove, texts));
    act(() => bare.result.current.start({ id: "secreto" }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("secreto");
    bare.unmount();
    warn.mockClear();
    const { result } = renderHook(() => useDeferredDelete(remove, texts), { wrapper });
    act(() => result.current.start({ id: "a" }));
    expect(warn).not.toHaveBeenCalled();
  });

  it("avisa aunque haya un ToastProvider en otro lado de la página (mira el contexto, no el DOM)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Un proveedor montado aparte: su contenedor `.y-toasts` está en la página.
    render(<ToastProvider>{null}</ToastProvider>);
    expect(document.querySelector(".y-toasts")).not.toBeNull();
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeferredDelete(remove, texts));
    act(() => result.current.start({ id: "a" }));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("si un aviso nuevo saca al de deshacer de la pila, el borrado sale", () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () => ({ del: useDeferredDelete(remove, texts), toast: useToast() }),
      { wrapper },
    );
    act(() => result.current.del.start({ id: "a" }));
    // Uno por vez (como llegan de verdad): el que queda cuarto en la pila sale.
    for (let i = 0; i < TOAST_STACK; i++) {
      act(() => {
        result.current.toast(`Otro ${i}`);
      });
    }
    expect(remove).toHaveBeenCalledWith({ id: "a" });
  });
});
