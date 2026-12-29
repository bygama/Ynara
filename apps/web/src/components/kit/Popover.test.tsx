import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Popover } from "./Popover";
import { Tooltip } from "./Tooltip";

afterEach(() => vi.useRealTimers());

describe("Popover", () => {
  const Demo = () => (
    <>
      <Popover
        label="Elegir día"
        trigger={(props) => (
          <button type="button" {...props}>
            Día
          </button>
        )}
      >
        {(close) => (
          <>
            <button type="button">Anterior</button>
            <button type="button" onClick={close}>
              Listo
            </button>
          </>
        )}
      </Popover>
      <input aria-label="Después" />
    </>
  );

  it("lleva el foco adentro, se recorre con el Tab y cierra al salir sin robar el foco", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    await user.click(screen.getByRole("button", { name: "Día" }));
    expect(screen.getByRole("dialog", { name: "Elegir día" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Listo" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lo de adentro lo puede cerrar y el foco vuelve al botón", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    const trigger = screen.getByRole("button", { name: "Día" });
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Listo" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe("Tooltip", () => {
  it("aparece al llegar con el teclado y describe solo lo que el nombre no dice", () => {
    render(
      <Tooltip text="Buscar" shortcut="Ctrl K">
        <button type="button" aria-label="Buscar" />
      </Tooltip>,
    );
    const button = screen.getByRole("button", { name: "Buscar" });
    // El navegador distingue el foco del teclado; jsdom, no siempre.
    const visible = vi.spyOn(button, "matches").mockReturnValue(false);
    act(() => button.focus());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    act(() => button.blur());
    visible.mockReturnValue(true);
    act(() => button.focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent("Buscar");
    expect(button).toHaveAccessibleDescription("Ctrl K");
    // Escape la saca sin quedarse con la tecla: también cierra la hoja donde esté.
    let passed = false;
    act(() => {
      passed = fireEvent.keyDown(button, { key: "Escape" });
    });
    expect(passed).toBe(true);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(button).not.toHaveAttribute("aria-describedby");
  });

  it("con el puntero espera un momento; con el dedo no aparece", () => {
    vi.useFakeTimers();
    render(
      <Tooltip text="Se borra en 30 días">
        <button type="button">Papelera</button>
      </Tooltip>,
    );
    const button = screen.getByRole("button");
    fireEvent.pointerOver(button, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.pointerOver(button, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(300));
    expect(button).toHaveAccessibleDescription("Se borra en 30 días");
    // El puntero puede pasar a la ayuda para leerla.
    fireEvent.pointerOut(button, { relatedTarget: document.body });
    fireEvent.pointerOver(screen.getByRole("tooltip"), { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.pointerOut(screen.getByRole("tooltip"), { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
