import { describe, expect, it } from "vitest";
import {
  centerOn,
  clampView,
  durationFrom,
  easingFrom,
  frame,
  HOME,
  isHome,
  mix,
  panBy,
  pinch,
  reveal,
  toScreen,
  toWorld,
  wheelFactor,
  ZOOM_MAX,
  ZOOM_MIN,
  zoomAt,
} from "./viewport";

const BOX = { width: 400, height: 300 };

describe("viewport — la matemática del lienzo", () => {
  it("pasar a pantalla y volver al mundo da el mismo punto", () => {
    const view = { x: 37, y: -12, k: 1.7 };
    const p = { x: 120, y: 80 };
    const back = toWorld(view, toScreen(view, p));
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it("el zoom tiene tope de los dos lados", () => {
    expect(clampView({ x: 0, y: 0, k: 9 }, BOX).k).toBe(ZOOM_MAX);
    expect(clampView({ x: 0, y: 0, k: 0.1 }, BOX).k).toBe(ZOOM_MIN);
  });

  it("acercar hacia un punto deja quieto lo que está debajo", () => {
    const anchor = { x: 300, y: 100 };
    const before = toWorld(HOME, anchor);
    const next = zoomAt(HOME, anchor, 2, BOX);
    expect(next.k).toBe(2);
    const after = toWorld(next, anchor);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("la red nunca se pierde de vista: el paneo tiene límite", () => {
    const far = panBy(HOME, 5000, -5000, BOX);
    // Como mucho queda un 40 % de la caja vacío de cada lado.
    expect(far.x).toBeCloseTo(BOX.width * 0.4);
    expect(far.y).toBeCloseTo(-BOX.height * 0.4);
    const zoomed = panBy({ x: 0, y: 0, k: 2 }, -5000, 0, BOX);
    // El borde derecho del mundo (400 × 2 = 800) no pasa del 60 % de la caja.
    expect(zoomed.x + BOX.width * zoomed.k).toBeCloseTo(BOX.width * 0.6);
  });

  it("encuadrar un grupo lo centra y lo acerca sin pasarse", () => {
    const pts = [
      { x: 100, y: 100 },
      { x: 140, y: 120 },
    ];
    const view = frame(pts, BOX);
    const center = toScreen(view, { x: 120, y: 110 });
    expect(center.x).toBeCloseTo(BOX.width / 2);
    expect(center.y).toBeCloseTo(BOX.height / 2);
    expect(view.k).toBe(2);
    // Un grupo que ya no entra queda en el reposo, nunca más lejos.
    expect(
      frame(
        [
          { x: 0, y: 0 },
          { x: 400, y: 300 },
        ],
        BOX,
      ).k,
    ).toBe(1);
    expect(frame([], BOX)).toEqual(HOME);
  });

  it("centrar un punto lo lleva al medio sin cambiar el zoom", () => {
    const view = centerOn({ x: 0, y: 0, k: 1.5 }, { x: 150, y: 120 }, BOX);
    expect(view.k).toBe(1.5);
    const at = toScreen(view, { x: 150, y: 120 });
    expect(at.x).toBeCloseTo(200);
    expect(at.y).toBeCloseTo(150);
  });

  it("seguir al elegido mueve lo justo, y nada si ya se ve", () => {
    const view = { x: 0, y: 0, k: 2 };
    expect(reveal(view, { x: 100, y: 75 }, BOX, 40)).toBe(view);
    const next = reveal(view, { x: 300, y: 75 }, BOX, 40);
    expect(toScreen(next, { x: 300, y: 75 }).x).toBeCloseTo(BOX.width - 40);
    expect(next.y).toBe(0);
  });

  it("la rueda con Ctrl acerca hacia arriba y aleja hacia abajo, con tope por tick", () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    // Un tick de líneas pesa como 16 px por línea; uno enorme no salta de más.
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-48));
    expect(wheelFactor(-10000)).toBeCloseTo(wheelFactor(-240));
  });

  it("el pellizco sigue la distancia y deja lo de entre los dedos entre los dedos", () => {
    const a0 = { x: 180, y: 150 };
    const b0 = { x: 220, y: 150 };
    const a1 = { x: 160, y: 150 };
    const b1 = { x: 240, y: 150 };
    const next = pinch(HOME, a0, b0, a1, b1, BOX);
    expect(next.k).toBeCloseTo(2);
    const mid = toWorld(next, { x: 200, y: 150 });
    expect(mid.x).toBeCloseTo(200);
    expect(mid.y).toBeCloseTo(150);
  });

  it("un cuadro entre dos vistas arranca en una y termina en la otra", () => {
    const to = { x: -200, y: -150, k: 2 };
    expect(mix(HOME, to, 0, BOX)).toEqual(HOME);
    const end = mix(HOME, to, 1, BOX);
    expect(end.x).toBeCloseTo(to.x);
    expect(end.y).toBeCloseTo(to.y);
    expect(end.k).toBeCloseTo(2);
    // A mitad de camino el zoom va en escala geométrica.
    expect(mix(HOME, to, 0.5, BOX).k).toBeCloseTo(Math.SQRT2);
  });

  it("isHome tolera el redondeo de un gesto", () => {
    expect(isHome({ x: 0.2, y: -0.3, k: 1.0004 })).toBe(true);
    expect(isHome({ x: 3, y: 0, k: 1 })).toBe(false);
  });

  it("lee los tokens de movimiento: el resorte `linear()` y la duración", () => {
    const ease = easingFrom("linear(0, 0.5 25%, 1)");
    expect(ease(0)).toBe(0);
    expect(ease(0.25)).toBeCloseTo(0.5);
    expect(ease(0.625)).toBeCloseTo(0.75);
    expect(ease(1)).toBe(1);
    // Sin `linear()` (el respaldo o un test sin CSS), una salida suave.
    const fallback = easingFrom("");
    expect(fallback(0.5)).toBeGreaterThan(0.5);
    expect(durationFrom("450ms", 0)).toBe(450);
    expect(durationFrom(".2s", 0)).toBe(200);
    expect(durationFrom("", 300)).toBe(300);
  });
});
