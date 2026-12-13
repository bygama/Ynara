import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import {
  TOAST_ACTION_LIFE_MS,
  TOAST_LIFE_MS,
  type ToastHandle,
  ToastProvider,
  useHasToastProvider,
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

describe("ToastStack — la pila se cuenta al día", () => {
  it("cerrar uno y mostrar otro en el mismo tick no desaloja a nadie", () => {
    const onExpire = vi.fn();
    let second: ToastHandle = { close: () => {} };
    act(() => {
      show("Uno", { onExpire });
    });
    act(() => {
      second = show("Dos");
    });
    act(() => {
      show("Tres");
    });
    // Como `useDeferredDelete`: cierra el aviso anterior y muestra otro, sin pintar entre medio.
    act(() => {
      second.close();
      show("Cuatro");
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(10);
    });
    const texts = Array.from(document.querySelectorAll(".y-toast")).map((t) => t.textContent);
    expect(texts).toEqual(["Uno", "Tres", "Cuatro"]);
  });

  it("cuatro en el mismo tick desalojan a uno solo, una vez", () => {
    const onExpire = vi.fn();
    act(() => {
      show("Uno", { onExpire });
      show("Dos");
      show("Tres");
      show("Cuatro");
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(document.querySelectorAll(".y-toast")).toHaveLength(3);
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFE_MS * 2);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("ToastStack — onExpire que muestra otro aviso", () => {
  it("un toast() adentro del onExpire de un desalojado no deja más de tres", () => {
    const onExpire = vi.fn(() => {
      show("Ya no se puede deshacer.");
    });
    act(() => {
      show("Uno", { onExpire });
    });
    for (const text of ["Dos", "Tres"]) {
      act(() => {
        show(text);
      });
    }
    act(() => {
      show("Cuatro");
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10);
    });
    const texts = Array.from(document.querySelectorAll(".y-toast")).map((t) => t.textContent);
    expect(texts).toEqual(["Tres", "Cuatro", "Ya no se puede deshacer."]);
  });
});

describe("ToastStack — un onExpire que tira", () => {
  it("al desalojar, el error se reporta aparte y show() devuelve su handle igual", () => {
    const boom = new Error("boom");
    const reported: Array<() => void> = [];
    const queue = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((fn) => {
      reported.push(fn);
    });
    try {
      act(() => {
        show("Uno", {
          onExpire: () => {
            throw boom;
          },
        });
      });
      for (const text of ["Dos", "Tres"]) {
        act(() => {
          show(text);
        });
      }
      let handle: ToastHandle | undefined;
      act(() => {
        handle = show("Cuatro");
      });
      expect(handle).toBeDefined();
      expect(reported).toHaveLength(1);
      expect(() => reported[0]?.()).toThrow(boom);
      act(() => {
        vi.advanceTimersByTime(10);
      });
      const texts = Array.from(document.querySelectorAll(".y-toast")).map((t) => t.textContent);
      expect(texts).toEqual(["Dos", "Tres", "Cuatro"]);
      // El handle sirve: cierra «Cuatro».
      act(() => {
        handle?.close();
      });
      act(() => {
        vi.advanceTimersByTime(10);
      });
      expect(document.querySelectorAll(".y-toast")).toHaveLength(2);
    } finally {
      queue.mockRestore();
    }
  });
});

describe("ToastStack — pausa con el foco del teclado", () => {
  const undoable = (onExpire: () => void) =>
    show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() }, onExpire });
  /** Foco de teclado: una tecla antes del foco y `:focus-visible` matchea (jsdom también). */
  const keyboardFocus = () => {
    const undo = screen.getByRole("button", { name: "Deshacer" });
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => {
      undo.focus();
    });
    expect(undo).toHaveFocus();
    expect(undo.matches(":focus-visible")).toBe(true);
  };

  it("con el foco del teclado adentro no vence; mover el foco dentro del aviso no reanuda", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    const toast = document.querySelector(".y-toast") as HTMLElement;
    const text = toast.querySelector("span") as HTMLElement;
    keyboardFocus();
    const undo = screen.getByRole("button", { name: "Deshacer" });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 3);
    });
    expect(onExpire).not.toHaveBeenCalled();
    // El foco pasa a otra cosa del mismo aviso: sigue en pausa.
    fireEvent.focusOut(undo, { relatedTarget: text });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 3);
    });
    expect(onExpire).not.toHaveBeenCalled();
    expect(toast).toHaveClass("is-held");
    // El foco sale del aviso: el reloj sigue y vence una vez.
    fireEvent.focusOut(text, { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("el foco que deja un clic no pausa (el puntero ya pausa con el hover)", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    const toast = document.querySelector(".y-toast") as HTMLElement;
    const undo = screen.getByRole("button", { name: "Deshacer" });
    // Foco sin teclado (como el de un clic): no matchea `:focus-visible`.
    fireEvent.pointerDown(undo);
    fireEvent.mouseDown(undo);
    act(() => {
      undo.focus();
    });
    expect(undo).toHaveFocus();
    expect(undo.matches(":focus-visible")).toBe(false);
    expect(toast).not.toHaveClass("is-held");
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS + 10);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("puntero y foco juntos: reanuda solo cuando no queda ninguno", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    const toast = document.querySelector(".y-toast") as HTMLElement;
    fireEvent.pointerEnter(toast);
    keyboardFocus();
    const undo = screen.getByRole("button", { name: "Deshacer" });
    fireEvent.pointerLeave(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 3);
    });
    expect(onExpire).not.toHaveBeenCalled();
    fireEvent.pointerEnter(toast);
    fireEvent.focusOut(undo, { relatedTarget: null });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS * 3);
    });
    expect(onExpire).not.toHaveBeenCalled();
    fireEvent.pointerLeave(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("el que pasa atrás con el foco adentro no queda en pausa para siempre", () => {
    const onExpire = vi.fn();
    act(() => {
      undoable(onExpire);
    });
    keyboardFocus();
    expect(document.querySelector(".y-toast")).toHaveClass("is-held");
    // Llega otro: el de deshacer pasa atrás (inert) sin que llegue el `focusout`.
    act(() => {
      show("Otro");
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("ToastStack — el portal se muda", () => {
  it("al abrirse una hoja el aviso se dibuja adentro y su reloj sigue donde estaba", async () => {
    const onExpire = vi.fn();
    act(() => {
      show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() }, onExpire });
    });
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    // Se abre una hoja (el observer mira el atributo `open`).
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    expect(dialog.querySelector(".y-toast")).not.toBeNull();
    // Le quedaban 2000 ms: no vuelve a contar 6000.
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    dialog.remove();
  });

  it("al cerrarse la hoja vuelve al body y el reloj tampoco se reinicia", async () => {
    const onExpire = vi.fn();
    act(() => {
      show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() }, onExpire });
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    expect(dialog.querySelector(".y-toast")).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // Se cierra la hoja: el aviso vuelve al body con lo que le queda (2000 de 6000).
    await act(async () => {
      dialog.removeAttribute("open");
    });
    expect(dialog.querySelector(".y-toast")).toBeNull();
    const toast = document.querySelector(".y-toast") as HTMLElement;
    expect(toast.parentElement?.parentElement).toBe(document.body);
    const life = toast.querySelector(".y-toast-life") as HTMLElement;
    expect(life.style.animationDelay).toBe("-4000ms");
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    dialog.remove();
  });

  it("mudarse estando en pausa conserva lo que quedaba al pausar", async () => {
    const onExpire = vi.fn();
    act(() => {
      show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() }, onExpire });
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.pointerEnter(document.querySelector(".y-toast") as HTMLElement);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    // El aviso nuevo no trae el puntero encima: sigue desde los 5000 que quedaban.
    const life = dialog.querySelector(".y-toast-life") as HTMLElement;
    expect(life.style.animationDelay).toBe("-1000ms");
    act(() => {
      vi.advanceTimersByTime(4900);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    dialog.remove();
  });

  it("mudarse con menos de 600 ms no regala tiempo: vence cuando tocaba", async () => {
    const onExpire = vi.fn();
    act(() => {
      show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() }, onExpire });
    });
    act(() => {
      vi.advanceTimersByTime(TOAST_ACTION_LIFE_MS - 300);
    });
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    const life = dialog.querySelector(".y-toast-life") as HTMLElement;
    expect(life.style.animationDelay).toBe(`-${TOAST_ACTION_LIFE_MS - 300}ms`);
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    dialog.remove();
  });

  it("el filete de tiempo sigue desde lo consumido", async () => {
    act(() => {
      show("Borraste el evento.", { action: { label: "Deshacer", run: vi.fn() } });
    });
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    const life = dialog.querySelector(".y-toast-life") as HTMLElement;
    expect(life.style.animationDelay).toBe("-4000ms");
    dialog.remove();
  });
});

describe("useHasToastProvider", () => {
  it("dice si hay un ToastProvider arriba", () => {
    expect(renderHook(() => useHasToastProvider()).result.current).toBe(false);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    expect(renderHook(() => useHasToastProvider(), { wrapper }).result.current).toBe(true);
  });
});

describe("ToastStack — los relojes no quedan colgados", () => {
  /** Los mapas donde se guardó un reloj (`{ left, since }`), mirando `Map.prototype.set`. */
  function clockMaps(set: { mock: { calls: unknown[][]; contexts: unknown[] } }) {
    const maps = new Set<Map<unknown, unknown>>();
    set.mock.calls.forEach((call, i) => {
      const value = call[1];
      if (value !== null && typeof value === "object" && "since" in value) {
        maps.add(set.mock.contexts[i] as Map<unknown, unknown>);
      }
    });
    return [...maps];
  }

  it.each([
    ["con la salida animada (220 ms)", "normal"],
    ["con menos movimiento (salida en 0)", "reduce"],
  ] as const)("%s: después de cerrar y vencer, el mapa queda vacío", (_, motion) => {
    act(() => {
      useA11yStore.setState({ motion });
    });
    const set = vi.spyOn(Map.prototype, "set");
    try {
      let handle: ToastHandle = { close: () => {} };
      act(() => {
        show("Dos");
        handle = show("Uno", { action: { label: "Deshacer", run: vi.fn() } });
      });
      // «Uno», el de adelante, se pausa y se cierra pausado; «Dos», atrás, vence solo.
      const toasts = document.querySelectorAll<HTMLElement>(".y-toast");
      const front = toasts[toasts.length - 1] as HTMLElement;
      expect(front).toHaveTextContent("Uno");
      fireEvent.pointerEnter(front);
      expect(front).toHaveClass("is-held");
      act(() => {
        vi.advanceTimersByTime(500);
        handle.close();
      });
      act(() => {
        vi.advanceTimersByTime(TOAST_LIFE_MS + 1000);
      });
      expect(document.querySelector(".y-toast")).toBeNull();
      const maps = clockMaps(set);
      expect(maps).toHaveLength(1);
      expect(maps[0]?.size).toBe(0);
    } finally {
      set.mockRestore();
    }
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
