import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KIT_ICON_NAMES, KitIcon } from "./KitIcon";

describe("KitIcon", () => {
  it("dibuja cada ícono del set con trazo que no escala", () => {
    for (const name of KIT_ICON_NAMES) {
      const { container, unmount } = render(<KitIcon name={name} />);
      const shapes = container.querySelectorAll("svg > *");
      expect(shapes.length, name).toBeGreaterThan(0);
      for (const shape of shapes) {
        expect(shape.getAttribute("vector-effect"), name).toBe("non-scaling-stroke");
      }
      unmount();
    }
  });

  it("suma los utilitarios de la demo al set de marca", () => {
    for (const name of ["mic", "agenda", "check", "deshacer", "sol", "luna", "flecha"]) {
      expect(KIT_ICON_NAMES).toContain(name);
    }
    expect(KIT_ICON_NAMES).toContain("foco");
  });

  it("es decorativo sin título y se anuncia con él", () => {
    const { container } = render(<KitIcon name="buscar" />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    render(<KitIcon name="mic" title="Micrófono" />);
    expect(screen.getByRole("img", { name: "Micrófono" })).toBeInTheDocument();
  });
});
