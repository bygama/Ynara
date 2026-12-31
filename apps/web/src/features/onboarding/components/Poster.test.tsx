import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * La bienvenida con el diseño nuevo: el póster del territorio alrededor de los
 * mismos pasos (mismos títulos, mismos campos, mismas acciones). Apagado, los
 * tests de siempre (`StepShell.test.tsx`) cubren la vista de siempre.
 */

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/features");
});

async function loadWithNewDesign() {
  vi.doMock("@/lib/features", () => ({
    FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
  }));
  // Primero solo: con los tres pedidos a la vez, alguno puede tomar el de verdad.
  await import("@/lib/features");
  const [{ StepShell }, { StepFooter }, { PosterFrame }] = await Promise.all([
    import("./StepShell"),
    import("./StepFooter"),
    import("./PosterFrame"),
  ]);
  return { StepShell, StepFooter, PosterFrame };
}

describe("bienvenida — diseño nuevo", () => {
  it("el paso va en la tarjeta del póster, con su título como encabezado y el foco", async () => {
    const { StepShell } = await loadWithNewDesign();
    const { container } = render(
      <StepShell title="¿Cómo te llamo?" subtitle="Lo uso solo cuando hablo con vos.">
        <input aria-label="Tu nombre" />
      </StepShell>,
    );
    const card = container.querySelector(".y-poster-card");
    expect(card).not.toBeNull();
    const heading = screen.getByRole("heading", { level: 1, name: "¿Cómo te llamo?" });
    expect(card).toContainElement(heading);
    expect(heading).toHaveFocus();
    expect(screen.getByText("Lo uso solo cuando hablo con vos.")).toBeInTheDocument();
    expect(screen.getByLabelText("Tu nombre")).toBeInTheDocument();
  });

  it("el primer paso lleva el titular de la guía, para Marfil y para Noche", async () => {
    const { StepShell } = await loadWithNewDesign();
    render(
      <StepShell hero title="Creá tu cuenta">
        <p>Formulario</p>
      </StepShell>,
    );
    expect(screen.getByText(/Pensar mejor,/)).toBeInTheDocument();
    expect(screen.getByText(/Orden que/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Creá tu cuenta" })).toBeInTheDocument();
  });

  it("la nota del paso va en el encabezado, después de la bajada", async () => {
    const { StepShell } = await loadWithNewDesign();
    render(
      <StepShell hero title="Creá tu cuenta" subtitle="Bajada" note={<p>Nota del paso</p>}>
        <p>Formulario</p>
      </StepShell>,
    );
    const header = screen.getByRole("heading", { level: 1 }).parentElement as HTMLElement;
    const textos = Array.from(header.querySelectorAll("p")).map((p) => p.textContent);
    expect(textos).toEqual(["Bajada", "Nota del paso"]);
  });

  it("lo de `after` va después del pie: la acción queda pegada a los campos", async () => {
    const { StepShell } = await loadWithNewDesign();
    render(
      <StepShell
        title="Creá tu cuenta"
        footer={<button type="submit">Crear cuenta</button>}
        after={<p>Alternativa</p>}
      >
        <input aria-label="Email" />
      </StepShell>,
    );
    const field = screen.getByLabelText("Email");
    const action = screen.getByRole("button", { name: "Crear cuenta" });
    const after = screen.getByText("Alternativa");
    expect(field.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(action.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(after.closest(".y-onb-after")).not.toBeNull();
    expect(after.closest(".y-onb-foot")).toBeNull();
  });

  it("el pie conserva las acciones, con la misma acción ancha que los otros pasos", async () => {
    const { StepFooter } = await loadWithNewDesign();
    const onBack = vi.fn();
    const onNext = vi.fn();
    render(<StepFooter onBack={onBack} onNext={onNext} nextLabel="Seguir" />);
    const next = screen.getByRole("button", { name: "Seguir" });
    // El mismo ancho que la acción propia de nombre, día y modos (no una píldora chica).
    expect(next).toHaveClass("sm:min-w-[220px]");
    expect(screen.getByRole("button", { name: "Atrás" })).toHaveClass("y-btn", "y-btn-quiet");
    await userEvent.click(next);
    await userEvent.click(screen.getByRole("button", { name: "Atrás" }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("en vuelo, el pie se deshabilita y lo dice", async () => {
    const { StepFooter } = await loadWithNewDesign();
    render(<StepFooter onBack={() => {}} onNext={() => {}} loading />);
    expect(screen.getByRole("button", { name: "Un momento…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Atrás" })).toBeDisabled();
  });

  it("el póster: la marca, el paso actual y un solo <main>", async () => {
    const { PosterFrame } = await loadWithNewDesign();
    const { container } = render(
      <PosterFrame current={2} total={6} short={false}>
        <p>Paso</p>
      </PosterFrame>,
    );
    expect(container.querySelector(".y-poster")).not.toBeNull();
    expect(screen.getByText("Paso 3 de 6")).toBeInTheDocument();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Ynara" }).length).toBeGreaterThan(0);
  });

  it("con el perfil guardado (la guía y el cierre), sin el paso", async () => {
    const { PosterFrame } = await loadWithNewDesign();
    render(
      <PosterFrame current={5} total={6} short done>
        <p>Guía</p>
      </PosterFrame>,
    );
    expect(screen.queryByText(/Paso \d de \d/)).toBeNull();
  });
});
