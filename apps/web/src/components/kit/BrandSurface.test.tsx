import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandSurface } from "./BrandSurface";
import { NodeField, RedPattern, Trama, Waves } from "./Textures";

describe("BrandSurface", () => {
  it("es una superficie de marca y por defecto va sin ondas (nada bajo el texto)", () => {
    const { container } = render(
      <BrandSurface>
        <h2>Lo próximo</h2>
      </BrandSurface>,
    );
    const surface = container.firstElementChild;
    expect(surface).toHaveClass("y-brand-surface");
    expect(surface?.querySelector(".y-waves")).toBeNull();
    expect(screen.getByRole("heading", { name: "Lo próximo" })).toBeInTheDocument();
  });

  it("las ondas, si van, ocupan el lado opuesto al texto", () => {
    const { container, rerender } = render(<BrandSurface waves="end">Texto</BrandSurface>);
    const end = container.querySelector(".y-waves");
    expect(end).toHaveClass("is-luz");
    expect(end).not.toHaveClass("is-start");
    expect(end).toHaveAttribute("aria-hidden", "true");
    rerender(<BrandSurface waves="start">Texto</BrandSurface>);
    expect(container.querySelector(".y-waves")).toHaveClass("is-luz", "is-start");
  });

  it("acepta otro elemento y sus atributos, y puede ir sin ondas", () => {
    render(
      <BrandSurface as="section" aria-label="Voz" className="extra">
        Hola
      </BrandSurface>,
    );
    const section = screen.getByRole("region", { name: "Voz" });
    expect(section).toHaveClass("y-brand-surface", "extra");
    expect(section.querySelector(".y-waves")).toBeNull();
  });
});

describe("texturas", () => {
  it("son capas decorativas, fuera del árbol de accesibilidad", () => {
    const { container } = render(
      <div>
        <Waves tone="noche" />
        <Trama />
        <NodeField />
        <RedPattern density="densa" />
      </div>,
    );
    const layers = container.querySelectorAll("i");
    expect(layers).toHaveLength(4);
    for (const layer of layers) expect(layer).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".y-waves")).toHaveClass("is-noche");
    expect(container.querySelector(".y-red")).toHaveClass("is-densa");
  });
});
