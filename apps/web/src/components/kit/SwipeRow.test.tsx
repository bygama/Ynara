import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SwipeRow } from "./SwipeRow";

const done = vi.fn();
const later = vi.fn();
const tap = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
});

function setup(props: { left?: boolean } = { left: true }) {
  const { container } = render(
    <SwipeRow
      right={{ label: "Listo", icon: "check", run: done }}
      left={props.left ? { label: "Mañana", icon: "historial", run: later } : undefined}
    >
      <button type="button" onClick={tap}>
        Comprar pan
      </button>
    </SwipeRow>,
  );
  return container.querySelector(".y-swipe-in") as HTMLElement;
}

function swipe(dx: number, { dy = 0, type = "touch", end = "pointerUp" as const } = {}) {
  const row = screen.getByRole("button");
  const at = { pointerId: 1, pointerType: type, isPrimary: true };
  fireEvent.pointerDown(row, { ...at, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(row, { ...at, clientX: 100 + dx / 2, clientY: 100 + dy });
  fireEvent.pointerMove(row, { ...at, clientX: 100 + dx, clientY: 100 + dy });
  return () => fireEvent[end](row, { ...at, clientX: 100 + dx, clientY: 100 + dy });
}

describe("SwipeRow", () => {
  it("sigue al dedo y, pasado el tercio, hace la acción de ese lado sin tocar la fila", () => {
    const front = setup();
    const release = swipe(150);
    expect(front.style.translate).toBe("150.0px 0");
    expect(front.parentElement).toHaveClass("is-armed");
    release();
    fireEvent.click(screen.getByRole("button"));
    expect(done).toHaveBeenCalledTimes(1);
    expect(tap).not.toHaveBeenCalled();
    expect(front.style.translate).toBe("");
    swipe(-150)();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it("corto, cancelado, en vertical o con el mouse no hace nada; el toque sigue andando", () => {
    const front = setup();
    swipe(60)();
    swipe(20, { dy: 200 })();
    swipe(200, { type: "mouse" })();
    fireEvent.pointerCancel(screen.getByRole("button"), { pointerId: 1 });
    expect(done).not.toHaveBeenCalled();
    expect(front.style.translate).toBe("");
    fireEvent.pointerDown(screen.getByRole("button"), { pointerType: "touch", isPrimary: true });
    fireEvent.click(screen.getByRole("button"));
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it("hacia un lado sin acción se resiste, y lo dibujado no se lee", () => {
    const front = setup({ left: false });
    const release = swipe(-280);
    expect(Math.abs(Number.parseFloat(front.style.translate))).toBeLessThan(60);
    release();
    expect(done).not.toHaveBeenCalled();
    expect(screen.getByText("Listo").closest("[aria-hidden]")).not.toBeNull();
  });
});
