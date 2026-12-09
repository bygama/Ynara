import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { YnaraOrb } from "./YnaraOrb";

describe("YnaraOrb", () => {
  it("es decorativo puro: aria-hidden, sin rol ni foco", () => {
    const { container } = render(<YnaraOrb />);
    const orb = container.firstElementChild as HTMLElement;
    expect(orb).toHaveAttribute("aria-hidden");
    expect(orb.querySelector("button, a, [tabindex]")).toBeNull();
  });

  it("respeta el tamaño pedido y el latido calmo por default", () => {
    const { container } = render(<YnaraOrb size={60} />);
    const orb = container.firstElementChild as HTMLElement;
    expect(orb.style.width).toBe("60px");
    expect(orb.style.height).toBe("60px");
    expect(orb.style.getPropertyValue("--orb-beat")).toBe("4200ms");
  });

  it("thinking acelera el latido vía --orb-beat (sin pisar la cascada de motion)", () => {
    const { container } = render(<YnaraOrb thinking />);
    const orb = container.firstElementChild as HTMLElement;
    expect(orb.style.getPropertyValue("--orb-beat")).toBe("1500ms");
  });

  it("se tiñe con la marca del modo activo (aclarada en Noche); sin modo cae al azul de marca", () => {
    const { container: conModo } = render(<YnaraOrb modeId="bienestar" />);
    expect(conModo.innerHTML).toContain("var(--mode-bienestar-mark)");

    const { container: sinModo } = render(<YnaraOrb />);
    expect(sinModo.innerHTML).toContain("var(--color-azul)");
  });

  it("el diamante central lleva la clase rotate-45 y el latido no rota", () => {
    // Los 45° viven una sola vez, en la clase (propiedad `rotate`). El
    // keyframe solo escala: si también rotara, las dos rotaciones se sumarían
    // (90°) y el diamante se vería cuadrado.
    const { container } = render(<YnaraOrb />);
    expect(container.querySelector(".anim-orb-core")?.className).toContain("rotate-45");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../styles/motion.css"),
      "utf8",
    );
    const keyframe = css.match(/@keyframes ynara-orb-core\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(keyframe).toContain("scale(1.18)");
    expect(keyframe).not.toMatch(/rotate/);
  });
});

describe("YnaraOrb · halo", () => {
  it("el halo se funde a transparente y va detrás del contenido vecino", () => {
    const { container } = render(<YnaraOrb modeId="vida" glow="halo" />);
    const halo = container.querySelector<HTMLElement>(".-z-10");
    expect(halo?.style.background).toContain("closest-side");
    expect(halo?.style.background).toContain("var(--mode-vida-mark)");
    expect(halo?.style.background).not.toContain("var(--color-bg)");
  });

  it.each([
    [56, 16], // Hoy: el saludo va a `gap-4`
    [34, 8], // la cabecera de una conversación: «Ynara» va a `gap-2`
  ])("con %i px, el halo no pasa los %i px de aire que lo separan del texto vecino", (size, gap) => {
    const { container } = render(<YnaraOrb size={size} glow="halo" />);
    const halo = container.querySelector<HTMLElement>(".-z-10");
    const spill = -Number.parseFloat(halo?.style.inset ?? "");
    expect(spill).toBeGreaterThan(0);
    expect(spill).toBeLessThanOrEqual(gap);
  });

  it("los otros niveles no se mandan atrás (dentro de una card quedarían tapados)", () => {
    const { container } = render(<YnaraOrb modeId="vida" />);
    expect(container.querySelector(".-z-10")).not.toBeInTheDocument();
  });
});
