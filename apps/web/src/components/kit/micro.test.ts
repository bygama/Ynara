import { afterEach, describe, expect, it, vi } from "vitest";
import { appear, glint, motion, pop, vtName } from "./micro";

afterEach(() => {
  for (const g of document.querySelectorAll(".y-glint")) g.remove();
});

function animatable() {
  const el = document.createElement("div");
  const animate = vi.fn();
  Object.defineProperty(el, "animate", { value: animate });
  return { el, animate };
}

describe("micro", () => {
  it("motion da la duración del resorte y una curva aunque no haya tokens", () => {
    const m = motion("smooth");
    expect(m.duration).toBe(450);
    expect(m.easing).toMatch(/cubic-bezier|linear/);
  });

  it("con menos movimiento no anima nada", () => {
    const { el, animate } = animatable();
    appear(el, { reduced: true });
    pop(el, { reduced: true });
    glint(el, { reduced: true });
    expect(animate).not.toHaveBeenCalled();
    expect(document.querySelector(".y-glint")).toBeNull();
  });

  it("appear funde y sube (o solo funde con `fade`)", () => {
    const { el, animate } = animatable();
    appear(el, { reduced: false });
    expect(animate).toHaveBeenCalledTimes(2);
    const other = animatable();
    appear(other.el, { reduced: false, fade: true });
    expect(other.animate).toHaveBeenCalledTimes(1);
  });

  it("glint deja un destello decorativo que se va solo", () => {
    const { el } = animatable();
    glint(el, { reduced: false });
    const g = document.querySelector(".y-glint");
    expect(g).toHaveAttribute("aria-hidden", "true");
    g?.dispatchEvent(new Event("animationend"));
    expect(document.querySelector(".y-glint")).toBeNull();
  });

  it("vtName pone el nombre de transición y lo saca", () => {
    const el = document.createElement("div");
    const clear = vtName(el, "ev-node");
    expect(el.style.getPropertyValue("view-transition-name")).toBe("ev-node");
    clear();
    expect(el.style.getPropertyValue("view-transition-name")).toBe("");
  });
});
