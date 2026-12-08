import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoModeStore } from "@/features/chat/autoMode";
import { useActiveModeStore } from "@/stores/mode";
import { ModeSheet } from "./ModeSheet";

// jsdom no implementa showModal/close del <dialog> (igual que Sheet.test).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  useActiveModeStore.getState().reset();
  useAutoModeStore.setState({ enabled: false });
});

const clickMode = (label: string) => {
  const button = screen.getByText(label, { exact: true }).closest("button");
  expect(button).not.toBeNull();
  fireEvent.click(button as HTMLButtonElement);
};

describe("ModeSheet", () => {
  it("lista los 5 modos y marca el actual", () => {
    render(<ModeSheet open onClose={() => {}} current="estudio" />);
    expect(screen.getByRole("heading", { name: /elegí cómo te acompaño/i })).toBeInTheDocument();
    // 5 modos; excluimos el botón "Cerrar" del Sheet (chrome, no un modo).
    const modeButtons = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-label") !== "Cerrar");
    expect(modeButtons).toHaveLength(5);
    expect(screen.getByText("Estudio", { exact: true }).closest("button")).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("muestra el micro-indicador de capacidad por modo (agente vs conversa)", () => {
    render(<ModeSheet open onClose={() => {}} current="estudio" />);
    // Productividad y Memoria son agente (isAgentMode); el resto conversa.
    expect(screen.getAllByText("Actúa por vos")).toHaveLength(2);
    expect(screen.getAllByText("Solo conversa")).toHaveLength(3);
  });

  it("elegir un modo fija el modo global, llama onAfterPick y cierra", () => {
    const onClose = vi.fn();
    const onAfterPick = vi.fn();
    render(<ModeSheet open onClose={onClose} current="estudio" onAfterPick={onAfterPick} />);
    clickMode("Vida");

    expect(useActiveModeStore.getState().mode).toBe("vida");
    expect(onAfterPick).toHaveBeenCalledWith("vida");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("no renderiza el contenido cuando está cerrado", () => {
    render(<ModeSheet open={false} onClose={() => {}} current="estudio" />);
    expect(screen.queryByText(/elegí cómo te acompaño/i)).not.toBeInTheDocument();
  });
});

describe("ModeSheet — «Automático» (ADR-035)", () => {
  it("con el flag prendido va primero y se marca como actual", () => {
    useAutoModeStore.setState({ enabled: true });
    render(<ModeSheet open onClose={() => {}} current="auto" />);
    const modeButtons = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-label") !== "Cerrar");
    expect(modeButtons).toHaveLength(6);
    expect(modeButtons[0]).toHaveTextContent("Automático");
    expect(modeButtons[0]).toHaveAttribute("aria-current", "true");
  });

  it("elegirlo prende «Automático» sin tocar el modo que tiñe la app", () => {
    useAutoModeStore.setState({ enabled: true });
    useActiveModeStore.getState().setMode("vida");
    const onAfterPick = vi.fn();
    render(<ModeSheet open onClose={() => {}} current="vida" onAfterPick={onAfterPick} />);
    clickMode("Automático");
    expect(useActiveModeStore.getState()).toMatchObject({ mode: "vida", auto: true });
    expect(onAfterPick).toHaveBeenCalledWith("auto");
  });
});
