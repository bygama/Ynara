/**
 * La superficie del agua vista de costado: una fila de puntos que se tironean entre
 * vecinos. Si uno se mueve arrastra a los de al lado, y de ahí salen las ondas.
 * Todo en píxeles del dibujo (`--u`) y segundos. Para abajo es positivo.
 */

/** Cada cuánto hay un punto. */
export const SPACING = 8;

const SPEED = 760; // qué tan rápido viaja una onda
const WEIGHT = 46; // cuánto tira la superficie para volver a quedar plana
const DRAG = 1.5; // cuánto se frena
const SMOOTH = 1500; // cuánto se borran las arruguitas más finas
const STEP = 1 / 240;

/** La forma del pozo que hace la punta al empujar: cuanto más hondo, más angosto. */
export function dent(distance: number, depth: number, limit: number) {
  const width = 132 - 70 * Math.min(1, Math.abs(depth) / limit);
  return depth * Math.exp(-(distance * distance) / (2 * width * width));
}

export function createSurface(count: number) {
  const height = new Float32Array(count);
  const speed = new Float32Array(count);
  const pull = new Float32Array(count);
  let pending = 0;

  const tick = () => {
    const d2 = SPACING * SPACING;
    for (let i = 0; i < count; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(count - 1, i + 1);
      const bend = (height[a] ?? 0) + (height[b] ?? 0) - 2 * (height[i] ?? 0);
      const slip = (speed[a] ?? 0) + (speed[b] ?? 0) - 2 * (speed[i] ?? 0);
      pull[i] =
        (SPEED * SPEED * bend + SMOOTH * slip) / d2 -
        WEIGHT * (height[i] ?? 0) -
        DRAG * (speed[i] ?? 0);
    }
    // En las puntas la onda se va de la pantalla: si no, rebotaría como en una pileta.
    const shore = Math.round(count * 0.1);
    for (let i = 0; i < count; i++) {
      const edge = Math.min(i, count - 1 - i);
      const fade = edge < shore ? 1 - 0.05 * (1 - edge / shore) : 1;
      speed[i] = ((speed[i] ?? 0) + (pull[i] ?? 0) * STEP) * fade;
      height[i] = ((height[i] ?? 0) + (speed[i] ?? 0) * STEP) * fade;
    }
  };

  return {
    height,
    /** Suelta un pozo en `center`: `kick` es el envión con el que vuelve. */
    release(center: number, depth: number, limit: number, kick: number) {
      for (let i = 0; i < count; i++) {
        const shape = dent(i * SPACING - center, depth, limit);
        height[i] = (height[i] ?? 0) + shape;
        speed[i] = (speed[i] ?? 0) - (shape / Math.abs(depth)) * kick;
      }
    },
    /** Avanza lo que pasó desde el último cuadro. Devuelve `false` cuando ya está quieta. */
    advance(seconds: number) {
      pending += Math.min(seconds, 0.05);
      while (pending >= STEP) {
        tick();
        pending -= STEP;
      }
      for (let i = 0; i < count; i++) {
        if (Math.abs(height[i] ?? 0) > 0.15 || Math.abs(speed[i] ?? 0) > 2) return true;
      }
      height.fill(0);
      speed.fill(0);
      return false;
    },
  };
}

export type Surface = ReturnType<typeof createSurface>;

/** El contorno del agua para un `path`: la superficie, más lo que esté empujando la punta. */
export function outline(
  surface: Surface,
  box: { wide: number; tall: number; u: number },
  center: number,
  press: number,
  limit: number,
) {
  const crest = 220 * box.u;
  let d = `M0 ${box.tall}`;
  surface.height.forEach((h, i) => {
    const x = i * SPACING;
    const y = h + (press ? dent(x - center, press, limit) : 0);
    d += `L${(x * box.u).toFixed(1)} ${(crest + y * box.u).toFixed(2)}`;
  });
  return `${d}L${box.wide} ${box.tall}Z`;
}
