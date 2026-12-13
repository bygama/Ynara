import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { setDiamondLevel, YnaraDiamond } from "./YnaraDiamond";

describe("YnaraDiamond", () => {
  it("es decorativo por defecto y respira en reposo", () => {
    const { container } = render(<YnaraDiamond />);
    const el = container.querySelector(".y-diamond");
    expect(el).toHaveAttribute("aria-hidden", "true");
    expect(el).toHaveAttribute("data-state", "idle");
    expect(el?.querySelectorAll("i")).toHaveLength(4);
  });

  it("con `label` se anuncia como imagen", () => {
    render(<YnaraDiamond label="Ynara está pensando" state="thinking" />);
    const img = screen.getByRole("img", { name: "Ynara está pensando" });
    expect(img).toHaveAttribute("data-state", "thinking");
    expect(img).not.toHaveAttribute("aria-hidden");
  });

  it("toma el tamaño de la caja", () => {
    const { container } = render(<YnaraDiamond size={40} />);
    const el = container.querySelector<HTMLElement>(".y-diamond");
    expect(el?.style.getPropertyValue("--size")).toBe("40px");
  });
});

describe("setDiamondLevel", () => {
  it("escribe el nivel como variable CSS, acotado entre 0 y 1, y marca el modo en vivo", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<YnaraDiamond ref={ref} state="listening" />);
    const el = ref.current as HTMLSpanElement;
    setDiamondLevel(el, 0.5);
    expect(el.style.getPropertyValue("--level")).toBe("0.500");
    expect(el.dataset.live).toBe("");
    setDiamondLevel(el, 4);
    expect(el.style.getPropertyValue("--level")).toBe("1.000");
    setDiamondLevel(el, Number.NaN);
    expect(el.style.getPropertyValue("--level")).toBe("0.000");
  });

  it("con menos movimiento el nivel queda en cero", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<YnaraDiamond ref={ref} state="speaking" />);
    setDiamondLevel(ref.current, 0.8, { reduced: true });
    expect(ref.current?.style.getPropertyValue("--level")).toBe("0.000");
  });

  it("`null` vuelve al latido solo", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<YnaraDiamond ref={ref} state="speaking" />);
    const el = ref.current as HTMLSpanElement;
    setDiamondLevel(el, 0.3);
    setDiamondLevel(el, null);
    expect(el.dataset.live).toBeUndefined();
    expect(el.style.getPropertyValue("--level")).toBe("");
  });

  it("no rompe sin elemento", () => {
    expect(() => setDiamondLevel(null, 0.5)).not.toThrow();
  });
});
