import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/features");
});

async function renderWith(newDesign: boolean) {
  vi.doMock("@/lib/features", () => ({
    FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign },
  }));
  const { KitRoot } = await import("./KitRoot");
  return render(
    <KitRoot>
      <p>Bienvenida</p>
    </KitRoot>,
  );
}

describe("KitRoot", () => {
  it("apagado devuelve los hijos tal cual, sin un nodo de más", async () => {
    const { container } = await renderWith(false);
    expect(container.innerHTML).toBe("<p>Bienvenida</p>");
  });

  it("prendido envuelve con la raíz del kit (lienzo, tipografía y grano)", async () => {
    const { container } = await renderWith(true);
    const root = container.querySelector(".y-kit-root");
    expect(root).not.toBeNull();
    expect(root).toHaveTextContent("Bienvenida");
  });
});
