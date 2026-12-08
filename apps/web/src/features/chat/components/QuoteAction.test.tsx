import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUOTE_OFFER_ANNOUNCEMENT, QuoteAction } from "./QuoteAction";

/**
 * «Citar» sobre una selección. jsdom no tiene layout: se le da a `Range` una
 * caja y a `matchMedia` un puntero fino, como en un escritorio.
 */

const box = { top: 300, bottom: 320, left: 100, right: 300, width: 200, height: 20 };

function select(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

async function release() {
  fireEvent.pointerUp(document);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
}

/** Lo que se ve del hilo: de 100 a 700 px de alto. */
let thread = { top: 100, bottom: 700, left: 0, right: 400, width: 400, height: 600 };

beforeEach(() => {
  thread = { top: 100, bottom: 700, left: 0, right: 400, width: 400, height: 600 };
  Range.prototype.getBoundingClientRect = () => box as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => thread as DOMRect,
  );
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) => ({ matches: true, media: query }) as MediaQueryList,
  );
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

function Thread({ onQuote }: { onQuote: (quote: string) => void }) {
  return (
    <div data-thread="">
      <p>una pregunta de la persona</p>
      <div data-answer="">
        <p>El café con Carla quedó para el miércoles.</p>
      </div>
      <QuoteAction onQuote={onQuote} />
    </div>
  );
}

describe("QuoteAction", () => {
  it("ofrece «Citar» sobre un pasaje de una respuesta y lo pasa al apretar", async () => {
    const onQuote = vi.fn();
    const user = userEvent.setup();
    render(<Thread onQuote={onQuote} />);

    select(screen.getByText(/El café con Carla/));
    await release();

    // Un lector se entera de que apareció.
    expect(screen.getByText(QUOTE_OFFER_ANNOUNCEMENT)).toHaveAttribute("aria-live", "polite");
    await user.click(screen.getByRole("button", { name: "Citar" }));
    expect(onQuote).toHaveBeenCalledWith("El café con Carla quedó para el miércoles.");
    expect(screen.queryByText(QUOTE_OFFER_ANNOUNCEMENT)).toBeNull();
    expect(document.getSelection()?.isCollapsed).toBe(true);
    expect(screen.queryByRole("button", { name: "Citar" })).toBeNull();
  });

  it("fuera de una respuesta no ofrece nada", async () => {
    render(<Thread onQuote={vi.fn()} />);

    select(screen.getByText("una pregunta de la persona"));
    await release();

    expect(screen.queryByRole("button", { name: "Citar" })).toBeNull();
  });

  it("en una pantalla táctil no ofrece nada: ahí está la barra del sistema", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) => ({ matches: false, media: query }) as MediaQueryList,
    );
    render(<Thread onQuote={vi.fn()} />);

    select(screen.getByText(/El café con Carla/));
    await release();

    expect(screen.queryByRole("button", { name: "Citar" })).toBeNull();
  });

  it("con la selección scrolleada fuera del hilo, no hay botón sobre la cabecera ni el campo", async () => {
    thread = { ...thread, top: 400 };
    render(<Thread onQuote={vi.fn()} />);

    select(screen.getByText(/El café con Carla/));
    await release();

    expect(screen.queryByRole("button", { name: "Citar" })).toBeNull();
  });

  it("si arriba no entra dentro del hilo, va debajo de la selección", async () => {
    thread = { ...thread, top: 280 };
    render(<Thread onQuote={vi.fn()} />);

    select(screen.getByText(/El café con Carla/));
    await release();

    const pill = screen.getByRole("button", { name: "Citar" }).parentElement;
    expect(pill).toHaveStyle({ top: `${box.bottom + 8}px` });
  });
});
