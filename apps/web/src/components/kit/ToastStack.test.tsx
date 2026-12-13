import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import {
  TOAST_ACTION_LIFE_MS,
  TOAST_LIFE_MS,
  type ToastHandle,
  ToastProvider,
  useToast,
} from "./ToastStack";

let show: ReturnType<typeof useToast>;
function Grab() {
  show = useToast();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  // Sin animación de salida: los avisos se desmontan en el acto.
  useA11yStore.setState({ motion: "reduce" });
  render(
    <ToastProvider>
      <Grab />
    </ToastProvider>,
  );
});

afterEach(() => {
  vi.useRealTimers();
  useA11yStore.getState().reset();
});

describe("ToastStack", () => {
  it("se anuncia por una sola región viva y se va solo", () => {
    act(() => {
      show("Listo, agendado.");
    });
    expect(screen.getByRole("status")).toHaveTextContent("Listo, agendado.");
    // Un solo mecanismo: el aviso dibujado no trae rol ni región propia.
    const toast = document.querySelector(".y-toast") as HTMLElement;
    expect(toast).not.toHaveAttribute("role");
    expect(document.querySelectorAll("[aria-live]")).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFE_MS + 50);
    });
    expect(document.querySelector(".y-toast")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("con acción dura más, la acción corre y el aviso se cierra", () => {
    const run = vi.fn();
    act(() => {
      show("Borraste el pendiente.", { action: { label: "Deshacer", run } });
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFE_MS + 50);
    });
    const undo = screen.getByRole("button", { name: "Deshacer" });
    act(() => {
      undo.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(document.querySelector(".y-toast")).toBeNull();
    expect(TOAST_ACTION_LIFE_MS).toBeGreaterThan(TOAST_LIFE_MS);
  });

  it("se apilan hasta tres: el más nuevo adelante y los de atrás inertes", () => {
    act(() => {
      show("Uno");
      show("Dos");
      show("Tres");
    });
    const toasts = Array.from(document.querySelectorAll<HTMLElement>(".y-toast"));
    expect(toasts).toHaveLength(3);
    const front = toasts.find((t) => t.textContent === "Tres") as HTMLElement;
    expect(front.style.getPropertyValue("--k")).toBe("0");
    expect(front).not.toHaveAttribute("inert");
    expect(toasts.filter((t) => t.hasAttribute("inert"))).toHaveLength(2);
    act(() => {
      show("Cuatro");
    });
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(
      Array.from(document.querySelectorAll(".y-toast")).some((t) => t.textContent === "Uno"),
    ).toBe(false);
    expect(document.querySelectorAll(".y-toast")).toHaveLength(3);
  });

  it("devuelve cómo cerrarlo y un error se anuncia de inmediato", () => {
    let handle: ToastHandle = { close: () => {} };
    act(() => {
      handle = show("No pude guardar.", { variant: "error" });
    });
    expect(screen.getByRole("alert")).toHaveTextContent("No pude guardar.");
    act(() => {
      handle.close();
    });
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });
});

describe("useToast fuera del marco", () => {
  it("no hace nada (la app de siempre no tiene ToastProvider)", () => {
    const { result } = renderHook(() => useToast());
    expect(() => result.current("Hola").close()).not.toThrow();
  });
});
