import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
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

describe("ToastStack — onExpire", () => {
  const undoable = (onExpire: () => void, run = vi.fn()) =>
    show("Borraste el evento.", { action: { label: "Deshacer", run }, onExpire });

  it("se llama una vez cuando el aviso cierra por tiempo", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS - 50);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".y-toast")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("no se llama al deshacer", () => {
    const onExpire = vi.fn();
    const run = vi.fn();
    act(() => {
      undoable(onExpire, run);
    });
    act(() => {
      screen.getByRole("button", { name: "Deshacer" }).click();
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("si vence y el toque llega antes de que React pinte, gana el vencimiento (no corren los dos)", () => {
    const onExpire = vi.fn();
    const run = vi.fn();
    act(() => {
      undoable(onExpire, run);
    });
    const undo = screen.getByRole("button", { name: "Deshacer" });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS + 10);
      undo.click();
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("no se llama al descartarlo con close()", () => {
    const onExpire = vi.fn();
    let handle: ToastHandle = { close: () => {} };
    act(() => {
      handle = undoable(onExpire);
    });
    act(() => {
      handle.close();
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("se llama una vez cuando un cuarto aviso lo saca de la pila (ya no se puede deshacer)", () => {
    const onExpire = vi.fn();
    const run = vi.fn();
    // Uno por vez, como llegan en la app (la pila se mide sobre lo ya pintado).
    act(() => {
      undoable(onExpire, run);
    });
    for (const text of ["Dos", "Tres"]) {
      act(() => {
        show(text);
      });
    }
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      show("Cuatro");
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(
      Array.from(document.querySelectorAll(".y-toast")).some((t) =>
        t.textContent?.includes("Borraste el evento."),
      ),
    ).toBe(false);
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("al desmontarse el provider no se llama", () => {
    const onExpire = vi.fn();
    const { unmount } = render(
      <ToastProvider>
        <Grab />
      </ToastProvider>,
    );
    act(() => {
      undoable(onExpire);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 2);
    });
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("respeta la pausa: con el puntero encima no vence; al salir, vence una vez", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    const toast = document.querySelector(".y-toast") as HTMLElement;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.pointerEnter(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 3);
    });
    expect(onExpire).not.toHaveBeenCalled();
    expect(document.querySelector(".y-toast")).not.toBeNull();
    fireEvent.pointerLeave(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("ToastStack — el aviso que sale", () => {
  it("queda inert durante la animación de salida", () => {
    act(() => {
      useA11yStore.setState({ motion: "normal" });
    });
    let handle: ToastHandle = { close: () => {} };
    act(() => {
      handle = show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() } });
    });
    const toast = document.querySelector(".y-toast") as HTMLElement;
    expect(toast).not.toHaveAttribute("inert");
    act(() => {
      handle.close();
    });
    expect(toast).toHaveClass("is-out");
    expect(toast).toHaveAttribute("inert");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.querySelector(".y-toast")).toBeNull();
  });
});

describe("useToast fuera del marco", () => {
  it("no hace nada (la app de siempre no tiene ToastProvider)", () => {
    const { result } = renderHook(() => useToast());
    expect(() => result.current("Hola").close()).not.toThrow();
  });
});
