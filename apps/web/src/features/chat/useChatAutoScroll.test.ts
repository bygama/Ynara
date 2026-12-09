import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  isNearBottom,
  JUMP_BUTTON_THRESHOLD,
  NEAR_BOTTOM_THRESHOLD,
  useChatAutoScroll,
} from "./useChatAutoScroll";

// `useReducedMotion` mockeado para ejercer las dos ramas del salto (smooth/auto)
// sin depender del matchMedia real. Default: no-reduce (smooth).
const { reducedMock } = vi.hoisted(() => ({ reducedMock: vi.fn(() => false) }));
vi.mock("@/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMock(),
}));

afterEach(() => {
  reducedMock.mockReturnValue(false);
  vi.restoreAllMocks();
});

/** Scroller falso (jsdom no tiene layout): controla las métricas a mano. */
function fakeScroller(over: Partial<Record<string, unknown>> = {}): HTMLElement {
  return {
    scrollHeight: 500,
    scrollTop: 0,
    clientHeight: 100,
    scrollTo: vi.fn(),
    focus: vi.fn(),
    style: { setProperty: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    ...over,
  } as unknown as HTMLElement;
}

describe("isNearBottom", () => {
  it("es true pegado al fondo (gap 0)", () => {
    expect(isNearBottom(1000, 900, 100)).toBe(true); // 1000-900-100 = 0
  });

  it("es true dentro del umbral", () => {
    // gap = 1000 - 820 - 100 = 80 <= 96
    expect(isNearBottom(1000, 820, 100)).toBe(true);
  });

  it("es true justo en el umbral (límite inclusivo)", () => {
    // gap = 1000 - 804 - 100 = 96 <= 96
    expect(isNearBottom(1000, 804, 100)).toBe(true);
  });

  it("es false más allá del umbral", () => {
    // gap = 1000 - 700 - 100 = 200 > 96
    expect(isNearBottom(1000, 700, 100)).toBe(false);
  });

  it("trata el over-scroll (gap negativo) como pegado al fondo", () => {
    // gap = 1000 - 950 - 100 = -50 <= 96 (rubber-band / elastic scroll)
    expect(isNearBottom(1000, 950, 100)).toBe(true);
  });

  it("respeta un umbral custom", () => {
    expect(isNearBottom(1000, 700, 100, 200)).toBe(true); // gap 200 <= 200
    expect(isNearBottom(1000, 700, 100, 199)).toBe(false); // gap 200 > 199
  });

  it("expone el umbral por default", () => {
    expect(NEAR_BOTTOM_THRESHOLD).toBe(96);
  });
});

describe("useChatAutoScroll", () => {
  it("arranca sin botón y jumpToBottom es no-op con ref null", () => {
    const ref = { current: null };
    const { result } = renderHook(() => useChatAutoScroll(ref, "k0"));
    expect(result.current.showJumpButton).toBe(false);
    // No debe tirar aunque no haya scroller montado.
    expect(() => act(() => result.current.jumpToBottom())).not.toThrow();
  });

  it("jumpToBottom scrollea al fondo (smooth), enfoca el scroller y oculta el botón", () => {
    const el = fakeScroller();
    const ref = { current: el };

    const { result } = renderHook(() => useChatAutoScroll(ref, "k1"));
    act(() => result.current.jumpToBottom());

    const lastCall = (el.scrollTo as Mock).mock.lastCall?.[0];
    expect(lastCall).toMatchObject({ top: 500, behavior: "smooth" });
    expect(el.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(result.current.showJumpButton).toBe(false);
  });

  it("bajo reduced-motion el salto es instantáneo (behavior auto)", () => {
    reducedMock.mockReturnValue(true);
    const el = fakeScroller();

    const { result } = renderHook(() => useChatAutoScroll({ current: el }, "k2"));
    act(() => result.current.jumpToBottom());

    const lastCall = (el.scrollTo as Mock).mock.lastCall?.[0];
    expect(lastCall).toMatchObject({ behavior: "auto" });
  });
});

describe("useChatAutoScroll — cambio de alto del scroller", () => {
  let onResize: (() => void) | undefined;

  beforeEach(() => {
    onResize = undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          onResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pegado al fondo, re-pinea cuando el scroller cambia de alto (el composer crece)", () => {
    const el = fakeScroller({ scrollHeight: 800, scrollTop: 700, clientHeight: 100 });
    renderHook(() => useChatAutoScroll({ current: el }, "k3"));

    // El composer crece: el scroller se achica y el fondo queda más abajo.
    Object.assign(el, { clientHeight: 60 });
    act(() => onResize?.());
    expect(el.scrollTop).toBe(800);
  });

  it("si la persona subió, no la arrastra al fondo", () => {
    const el = fakeScroller({ scrollHeight: 800, scrollTop: 700, clientHeight: 100 });
    renderHook(() => useChatAutoScroll({ current: el }, "k4"));
    const onScroll = (el.addEventListener as Mock).mock.calls.find(
      ([type]) => type === "scroll",
    )?.[1] as () => void;

    Object.assign(el, { scrollTop: 100 });
    act(() => onScroll());
    act(() => onResize?.());
    expect(el.scrollTop).toBe(100);
  });
});

describe("useChatAutoScroll — el botón y el fundido", () => {
  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
  });

  function scrolled(el: HTMLElement, scrollTop: number) {
    const onScroll = (el.addEventListener as Mock).mock.calls.find(
      ([type]) => type === "scroll",
    )?.[1] as () => void;
    Object.assign(el, { scrollTop });
    act(() => onScroll());
  }

  it("un desliz chico no muestra «Ir al final»; subir más de 160 px, sí", () => {
    expect(JUMP_BUTTON_THRESHOLD).toBe(160);
    const el = fakeScroller({ scrollHeight: 1000, scrollTop: 900, clientHeight: 100 });
    const { result } = renderHook(() => useChatAutoScroll({ current: el }, "k5"));

    // 120 px arriba del fondo: ya no está pegado, pero el botón no aparece.
    scrolled(el, 780);
    expect(result.current.showJumpButton).toBe(false);

    scrolled(el, 700);
    expect(result.current.showJumpButton).toBe(true);
  });

  it("el borde de abajo se funde solo con contenido debajo", () => {
    const el = fakeScroller({ scrollHeight: 1000, scrollTop: 900, clientHeight: 100 });
    const setProperty = (el.style as unknown as { setProperty: Mock }).setProperty;
    renderHook(() => useChatAutoScroll({ current: el }, "k6"));
    expect(setProperty).toHaveBeenLastCalledWith("--thread-under", "0");

    scrolled(el, 888);
    expect(setProperty).toHaveBeenLastCalledWith("--thread-under", "0.5");

    scrolled(el, 500);
    expect(setProperty).toHaveBeenLastCalledWith("--thread-under", "1");
  });
});

describe("useChatAutoScroll — el hilo se achica", () => {
  it("si al descartar mensajes el fondo queda a la vista, se vuelve a pegar y no hay botón", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    const el = fakeScroller({ scrollHeight: 800, scrollTop: 700, clientHeight: 100 });
    const { result, rerender } = renderHook(({ key }) => useChatAutoScroll({ current: el }, key), {
      initialProps: { key: "largo" },
    });
    const onScroll = (el.addEventListener as Mock).mock.calls.find(
      ([type]) => type === "scroll",
    )?.[1] as () => void;

    // La persona sube: aparece el botón.
    Object.assign(el, { scrollTop: 100 });
    act(() => onScroll());
    rerender({ key: "otro" });
    expect(result.current.showJumpButton).toBe(true);

    // Repetir o editar descartan lo de abajo: el hilo ya no scrollea.
    Object.assign(el, { scrollHeight: 100, scrollTop: 0 });
    rerender({ key: "corto" });
    expect(result.current.showJumpButton).toBe(false);
  });
});

describe("useChatAutoScroll — al mandar", () => {
  function scrolledUp(el: HTMLElement) {
    const onScroll = (el.addEventListener as Mock).mock.calls.find(
      ([type]) => type === "scroll",
    )?.[1] as () => void;
    Object.assign(el, { scrollTop: 200 });
    act(() => onScroll());
    (el.scrollTo as Mock).mockClear();
  }

  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
  });

  it("con la persona arriba, un envío nuevo baja al fondo y vuelve a pegar", () => {
    const el = fakeScroller({ scrollHeight: 2000, scrollTop: 1900, clientHeight: 100 });
    const { result, rerender } = renderHook(
      ({ growth, pin }: { growth: string; pin: string | null }) =>
        useChatAutoScroll({ current: el }, growth, true, pin),
      { initialProps: { growth: "g1", pin: null as string | null } },
    );
    scrolledUp(el);
    expect(result.current.showJumpButton).toBe(true);

    // Manda: la pregunta nueva entra en vuelo. El hilo baja y no queda el botón.
    Object.assign(el, { scrollHeight: 2200 });
    rerender({ growth: "g2", pin: "u2" });
    expect((el.scrollTo as Mock).mock.lastCall?.[0]).toMatchObject({ top: 2200 });
    expect(result.current.showJumpButton).toBe(false);

    // La respuesta crece: sigue pegada.
    Object.assign(el, { scrollHeight: 2400 });
    rerender({ growth: "g3", pin: "u2" });
    expect((el.scrollTo as Mock).mock.lastCall?.[0]).toMatchObject({ top: 2400 });
  });

  it("un reintento (la misma pregunta vuelve a salir, sin crecer) también baja", () => {
    const el = fakeScroller({ scrollHeight: 2000, scrollTop: 1900, clientHeight: 100 });
    const { rerender } = renderHook(
      ({ pin }: { pin: string | null }) => useChatAutoScroll({ current: el }, "igual", true, pin),
      { initialProps: { pin: null as string | null } },
    );
    scrolledUp(el);

    rerender({ pin: "u1" });
    expect((el.scrollTo as Mock).mock.lastCall?.[0]).toMatchObject({ top: 2000 });
  });

  it("con el mismo turno en vuelo, subir se respeta", () => {
    const el = fakeScroller({ scrollHeight: 2000, scrollTop: 1900, clientHeight: 100 });
    const { rerender } = renderHook(
      ({ growth }: { growth: string }) => useChatAutoScroll({ current: el }, growth, true, "a1"),
      { initialProps: { growth: "g1" } },
    );
    scrolledUp(el);

    Object.assign(el, { scrollHeight: 2100 });
    rerender({ growth: "g2" });
    expect(el.scrollTo).not.toHaveBeenCalled();
  });
});
