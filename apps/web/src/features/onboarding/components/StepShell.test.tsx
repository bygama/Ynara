import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepShell } from "./StepShell";

// StepShell es un container presentacional puro — no usa hooks de framework
// ni store. Verificamos que la jerarquía editorial del lenguaje sobrio se
// respete: h1 con `--color-ink-deep`, subtítulo con `--color-ink-soft`, y
// que los slots opcionales (subtitle, footer) sólo monten cuando
// se pasan.

describe("StepShell", () => {
  it("renderiza el title como h1 con la tinta editorial del lenguaje sobrio", () => {
    render(
      <StepShell title="Antes que nada">
        <p>Contenido del step</p>
      </StepShell>,
    );

    const heading = screen.getByRole("heading", { level: 1, name: "Antes que nada" });
    expect(heading.className).toContain("text-[var(--color-ink-deep)]");
    expect(heading.className).toContain("text-title");
  });

  it("usa text-display en el title cuando hero (primera impresión del auth)", () => {
    render(
      <StepShell title="Antes que nada" hero>
        <p>Body</p>
      </StepShell>,
    );

    const heading = screen.getByRole("heading", { level: 1, name: "Antes que nada" });
    // hero → poster editorial (text-display), NO la escala normal de step.
    expect(heading.className).toContain("text-display");
    expect(heading.className).not.toContain("text-title");
    expect(heading.className).toContain("text-[var(--color-ink-deep)]");
  });

  it("renderiza el subtitle con ink-soft cuando se pasa", () => {
    render(
      <StepShell title="Título" subtitle="Subtítulo del step">
        <p>Body</p>
      </StepShell>,
    );

    const sub = screen.getByText("Subtítulo del step");
    expect(sub.className).toContain("text-[var(--color-ink-soft)]");
    expect(sub.className).toContain("text-body");
  });

  it("muestra la nota en el encabezado, después del subtítulo", () => {
    render(
      <StepShell title="Título" subtitle="Subtítulo del step" note={<p>Nota del paso</p>}>
        <p>Body</p>
      </StepShell>,
    );

    const header = screen.getByRole("heading", { level: 1 }).parentElement as HTMLElement;
    const textos = Array.from(header.querySelectorAll("p")).map((p) => p.textContent);
    expect(textos).toEqual(["Subtítulo del step", "Nota del paso"]);
  });

  it("omite el subtitle si no se pasa la prop", () => {
    render(
      <StepShell title="Solo título">
        <p>Body</p>
      </StepShell>,
    );

    // El header sólo debería tener el h1, sin párrafos hermanos.
    const heading = screen.getByRole("heading", { level: 1 });
    const header = heading.parentElement as HTMLElement;
    expect(header.querySelectorAll("p").length).toBe(0);
  });

  it("lleva el foco al h1 al montar (tabIndex -1) cuando nada más lo toma", () => {
    render(
      <StepShell title="Tu día">
        <p>Body</p>
      </StepShell>,
    );
    const heading = screen.getByRole("heading", { level: 1, name: "Tu día" });
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(heading).toHaveFocus();
  });

  it("no le roba el foco a un input con autoFocus del step", () => {
    render(
      <StepShell title="Tu nombre">
        {/* biome-ignore lint/a11y/noAutofocus: simula el autoFocus de los steps con input (auth/nombre) */}
        <input autoFocus aria-label="Nombre" />
      </StepShell>,
    );
    expect(screen.getByLabelText("Nombre")).toHaveFocus();
  });

  it("renderiza children en el body", () => {
    render(
      <StepShell title="T">
        <p data-testid="body-content">Cuerpo del step</p>
      </StepShell>,
    );

    expect(screen.getByTestId("body-content")).toBeDefined();
  });

  it("renderiza el footer slot cuando se pasa", () => {
    render(
      <StepShell
        title="T"
        footer={
          <button type="button" data-testid="step-footer">
            Siguiente
          </button>
        }
      >
        <p>Body</p>
      </StepShell>,
    );

    expect(screen.getByTestId("step-footer")).toBeDefined();
  });

  it("no monta el contenedor del footer si no se pasa la prop", () => {
    const { container } = render(
      <StepShell title="T">
        <p>Body</p>
      </StepShell>,
    );

    // El footer es el último hijo directo del root cuando existe; verificamos
    // que el root tenga sólo header + body (2 hijos), no 3.
    const root = container.firstElementChild as HTMLElement;
    expect(root.children.length).toBe(2);
  });

  it("acumula className extra del caller sobre el wrapper", () => {
    const { container } = render(
      <StepShell title="T" className="custom-class-x">
        <p>Body</p>
      </StepShell>,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("custom-class-x");
    // También mantiene las clases base del lenguaje sobrio (anim-fade-up).
    expect(root.className).toContain("anim-fade-up");
  });
});
