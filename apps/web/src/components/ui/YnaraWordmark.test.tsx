import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { YnaraMark } from "./YnaraMark";
import { LOCKUP, WORDMARK_D, YnaraWordmark } from "./YnaraWordmark";
import { YnaraWordmarkThemed } from "./YnaraWordmarkThemed";

/** La fuente del logo: `docs/brand/logos/` en la raíz del repo. */
const LOGOS = join(dirname(fileURLToPath(import.meta.url)), "../../../../../docs/brand/logos");
const source = (name: string) => readFileSync(join(LOGOS, name), "utf8");
const lastPathD = (svg: string) => [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].at(-1)?.[1];

/**
 * Los extremos de cada tramo de un `d` de SVG, en absolutas. Alcanza para medir
 * bases planas (el pie de la «Y», la base de la «n»), que son tramos rectos.
 */
function endpoints(d: string): Array<[number, number]> {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+\.?)(?:e-?\d+)?/g) ?? [];
  const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };
  const points: Array<[number, number]> = [];
  let [i, x, y, sx, sy, cmd] = [0, 0, 0, 0, 0, ""];
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i] ?? "")) cmd = tokens[i++] ?? "";
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    if (up === "Z") {
      [x, y] = [sx, sy];
      points.push([x, y]);
      continue;
    }
    const args = Array.from({ length: arity[up] ?? 0 }, () => Number(tokens[i++]));
    if (up === "H") x = (rel ? x : 0) + (args[0] ?? 0);
    else if (up === "V") y = (rel ? y : 0) + (args[0] ?? 0);
    else {
      x = (rel ? x : 0) + (args.at(-2) ?? 0);
      y = (rel ? y : 0) + (args.at(-1) ?? 0);
    }
    if (up === "M") {
      [sx, sy] = [x, y];
      cmd = rel ? "l" : "L";
    }
    points.push([x, y]);
  }
  return points;
}
const maxY = (d: string) => Math.max(...endpoints(d).map(([, y]) => y));

describe("YnaraWordmark", () => {
  it("es accesible: un solo role=img con aria-label Ynara", () => {
    const { getAllByRole } = render(<YnaraWordmark />);
    const imgs = getAllByRole("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toHaveAttribute("aria-label", "Ynara");
  });

  it("dibuja el nombre en trazos, no con texto ni con la fuente", () => {
    const { container } = render(<YnaraWordmark />);
    expect(container.querySelector("text")).toBeNull();
    expect(container.querySelector(`path[d="${WORDMARK_D}"]`)).toBeInTheDocument();
    // El símbolo va sin transformar: comparte el espacio de coordenadas del lockup.
    expect(container.querySelector("g[transform]")).toBeNull();
  });

  it("el alto fija el ancho por el viewBox (sin deformar)", () => {
    const { container } = render(<YnaraWordmark height={44} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("height", "44");
    // 44 × 2418.28 / 815.16 = 130.53…
    expect(svg).toHaveAttribute("width", "130.5");
  });

  it("la variante mono-light tiñe nombre y símbolo en marfil (para Noche)", () => {
    const { container } = render(<YnaraWordmark variant="mono-light" />);
    const html = container.innerHTML;
    expect(html).toContain("var(--color-marfil");
    expect(html).not.toContain("linearGradient");
  });

  it("la variante color usa los gradientes oficiales y el nombre en Noche fijo", () => {
    const { container } = render(<YnaraWordmark variant="color" />);
    expect(container.querySelector("linearGradient")).toBeInTheDocument();
    expect(container.querySelector(`path[d="${WORDMARK_D}"]`)).toHaveAttribute(
      "fill",
      "var(--color-noche, #242c3f)",
    );
  });

  it("la variante mono-dark es silueta + nombre en Noche (mono sobre claro, §11.1)", () => {
    const { container } = render(<YnaraWordmark variant="mono-dark" />);
    expect(container.innerHTML).not.toContain("linearGradient");
    expect(container.querySelector(`path[d="${WORDMARK_D}"]`)).toHaveAttribute(
      "fill",
      "var(--color-noche, #242c3f)",
    );
  });
});

describe("el lockup sale de docs/brand/logos", () => {
  it.each([
    "color",
    "noche",
    "marfil",
  ])("viewBox y nombre iguales a ynara-logo-horizontal-%s.svg", (v) => {
    const svg = source(`ynara-logo-horizontal-${v}.svg`);
    const { x, y, w, h } = LOCKUP.viewBox;
    expect(svg).toContain(`viewBox="${x} ${y} ${w} ${h}"`);
    expect(lastPathD(svg)).toBe(WORDMARK_D);
  });

  it("el pie del isotipo y la base de «Ynara» caen en la misma línea", () => {
    const { container } = render(<YnaraMark variant="mono-dark" />);
    const symbolD = container.querySelector("path")?.getAttribute("d") ?? "";
    // El pie de la «Y» del isotipo…
    expect(maxY(symbolD)).toBeCloseTo(LOCKUP.baselineY, 2);
    // …es la base de la «Y» y la «n» del nombre (las letras rectas, sin desborde óptico).
    const [yGlyph, nGlyph] = WORDMARK_D.split(/ (?=M)/);
    expect(maxY(yGlyph ?? "")).toBeCloseTo(LOCKUP.baselineY, 2);
    expect(maxY(nGlyph ?? "")).toBeCloseTo(LOCKUP.baselineY, 2);
  });

  it("entre el isotipo y el nombre hay un tronco de aire", () => {
    const { container } = render(<YnaraMark variant="mono-dark" />);
    const symbolD = container.querySelector("path")?.getAttribute("d") ?? "";
    const symbolRight = Math.max(...endpoints(symbolD).map(([px]) => px));
    const nameLeft = Math.min(...endpoints(WORDMARK_D).map(([px]) => px));
    // El borde derecho del isotipo es una curva: su extremo queda a <1 u del real.
    expect(nameLeft - symbolRight).toBeGreaterThan(LOCKUP.gap - 1);
    expect(nameLeft - symbolRight).toBeLessThan(LOCKUP.gap + 1);
  });
});

describe("YnaraWordmarkThemed", () => {
  it("dibuja la versión a color y la de Noche; el tema elige cuál se ve", () => {
    const { container } = render(<YnaraWordmarkThemed height={22} />);
    const [light, dark] = [...container.querySelectorAll("svg")];
    expect(light).toHaveClass("[html.theme-dark_&]:hidden");
    expect(light?.querySelector("linearGradient")).toBeInTheDocument();
    expect(dark).toHaveClass("hidden", "[html.theme-dark_&]:block");
    expect(dark?.innerHTML).toContain("var(--color-marfil");
  });
});
