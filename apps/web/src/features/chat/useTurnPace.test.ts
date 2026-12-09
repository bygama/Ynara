import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import { TURN_PACE, useTurnPace } from "./useTurnPace";

/** El ritmo del turno: de a una palabra, dentro de `maxBehind`, en reposo al montar. */

const BURST = Array.from({ length: 120 }, (_, i) => `palabra${i}`).join(" ");

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("useTurnPace", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useA11yStore.setState({ motion: "auto" });
  });

  it("en reposo al montar: lo que ya llegó se muestra entero", () => {
    const { result } = renderHook(() => useTurnPace("hola che", false));
    expect(result.current).toEqual({ shown: 8, settled: 8 });
  });

  it("una ráfaga entra de a palabras y termina dentro de maxBehind, aunque llegue el done", () => {
    const { result, rerender } = renderHook(({ text }) => useTurnPace(text, false), {
      initialProps: { text: "" },
    });
    rerender({ text: BURST });
    expect(result.current.shown).toBe(0);
    advance(300);
    const midway = result.current.shown;
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(BURST.length);
    // Siempre corta en el final de una palabra.
    expect(BURST.charAt(midway) === " " || midway === BURST.length).toBe(true);
    advance(TURN_PACE.maxBehind * 1000);
    expect(result.current.shown).toBe(BURST.length);
    advance(300);
    expect(result.current.settled).toBe(BURST.length);
  });

  it("pocas palabras van a una cada 30 ms como mucho", () => {
    const { result, rerender } = renderHook(({ text }) => useTurnPace(text, false), {
      initialProps: { text: "" },
    });
    rerender({ text: "uno dos tres" });
    advance(40);
    expect(result.current.shown).toBeLessThan("uno dos tres".length);
    advance(100);
    expect(result.current.shown).toBe("uno dos tres".length);
  });

  it.each([
    ["pasa por vacío", true],
    ["llega de una (React junta el retiro y el texto nuevo)", false],
  ])("el texto retirado antes de una tool no adelanta el nuevo (%s)", (_label, throughEmpty) => {
    const note = "No dijo hora, así que va a las nueve de la mañana.";
    const answer = "Listo, te la dejé a las 9, avisame si va a otra hora.";
    const { result, rerender } = renderHook(({ text }) => useTurnPace(text, false), {
      initialProps: { text: "" },
    });
    rerender({ text: note });
    advance(TURN_PACE.maxBehind * 1000 + 300);
    expect(result.current.shown).toBe(note.length);
    if (throughEmpty) rerender({ text: "" });
    rerender({ text: answer });
    // Arranca de cero: ni de golpe ni cortado a mitad de palabra.
    expect(result.current.shown).toBe(0);
    advance(40);
    expect(result.current.shown).toBeGreaterThan(0);
    expect(result.current.shown).toBeLessThan(answer.length);
    advance(TURN_PACE.maxBehind * 1000);
    expect(result.current.shown).toBe(answer.length);
  });

  it("tras un rechazo, el acuse que ya estaba a la vista no vuelve a entrar", () => {
    const shownText = "No puedo con eso.\n\nListo, hecho.";
    const { result, rerender } = renderHook(({ text }) => useTurnPace(text, false), {
      initialProps: { text: "" },
    });
    rerender({ text: shownText });
    advance(TURN_PACE.maxBehind * 1000 + 300);
    // El store cambia lo mostrado por lo guardado: solo el acuse.
    rerender({ text: "Listo, hecho." });
    expect(result.current).toEqual({ shown: 13, settled: 13 });
  });

  it("flush (cancelada o error) muestra todo de una", () => {
    const { result, rerender } = renderHook(({ text, flush }) => useTurnPace(text, flush), {
      initialProps: { text: "", flush: false },
    });
    rerender({ text: BURST, flush: false });
    rerender({ text: BURST, flush: true });
    expect(result.current.shown).toBe(BURST.length);
  });

  it("con movimiento reducido no hay ritmo: todo como llega", () => {
    useA11yStore.setState({ motion: "reduce" });
    const { result, rerender } = renderHook(({ text }) => useTurnPace(text, false), {
      initialProps: { text: "" },
    });
    rerender({ text: BURST });
    expect(result.current).toEqual({ shown: BURST.length, settled: BURST.length });
  });
});
