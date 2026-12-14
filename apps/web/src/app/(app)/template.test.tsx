import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppTemplate from "./template";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/features");
});

async function loadTemplate(newDesign: boolean) {
  vi.doMock("@/lib/features", () => ({
    FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign },
  }));
  return (await import("./template")).default;
}

describe("AppTemplate", () => {
  it("envuelve a los hijos con la transición de pantalla (anim-screen-in)", () => {
    const { container, getByText } = render(
      <AppTemplate>
        <p>contenido</p>
      </AppTemplate>,
    );
    expect(getByText("contenido")).toBeInTheDocument();
    const wrapper = container.firstElementChild;
    // La entrada de pantalla (§8.3) la neutraliza la cascada global de
    // reduced-motion; acá basta con verificar que el wrapper la lleva.
    // Opacidad pura (sin transform) para no anclar overlays fixed al template.
    expect(wrapper).toHaveClass("anim-screen-in");
    // Layout que conserva el contrato de scroll del shell (h-full / min-h-full).
    expect(wrapper).toHaveClass("flex", "flex-1", "flex-col");
  });

  it("en la app de siempre se puede encoger: el <main> es de alto fijo y cada vista scrollea adentro", async () => {
    const Template = await loadTemplate(false);
    const { container } = render(
      <Template>
        <p>contenido</p>
      </Template>,
    );
    expect(container.firstElementChild).toHaveClass("min-h-0");
    expect(container.firstElementChild).not.toHaveClass("y-screen");
  });

  it("con el diseño nuevo crece con su contenido: así el aire del final del <main> queda después de lo último", async () => {
    const Template = await loadTemplate(true);
    const { container } = render(
      <Template>
        <p>contenido</p>
      </Template>,
    );
    // Con `min-h-0` se queda del alto del panel, el contenido se le sale por abajo y
    // el final de cada pantalla termina tapado por la barra, el campo o el rincón.
    expect(container.firstElementChild).not.toHaveClass("min-h-0");
    expect(container.firstElementChild).toHaveClass("flex", "flex-1", "flex-col", "anim-screen-in");
    // El marco lo reconoce por esta clase: es la que usa el chat para volver a fijarle el alto.
    expect(container.firstElementChild).toHaveClass("y-screen");
  });
});
