import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type InstallPromptEvent, useInstallStore } from "../installStore";
import { InstallButton } from "./InstallButton";

// jsdom no implementa showModal/close del <dialog> (lo usa la hoja de iPhone).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

function installPrompt() {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event("beforeinstallprompt"), {
    prompt,
    userChoice: Promise.resolve({ outcome: "dismissed" }),
  }) as InstallPromptEvent;
  return { event, prompt };
}

describe("InstallButton", () => {
  beforeEach(() => {
    useInstallStore.setState(useInstallStore.getInitialState());
  });

  it("no se dibuja si no hay nada para ofrecer", () => {
    const { container } = render(<InstallButton />);

    expect(container).toBeEmptyDOMElement();
  });

  it("no se dibuja si Ynara ya está instalada", () => {
    useInstallStore.setState({ promptEvent: installPrompt().event, installed: true });

    const { container } = render(<InstallButton />);

    expect(container).toBeEmptyDOMElement();
  });

  it("con el aviso del navegador, el botón abre su cartel de instalación", () => {
    const { event, prompt } = installPrompt();
    useInstallStore.setState({ promptEvent: event });
    render(<InstallButton />);

    fireEvent.click(screen.getByRole("button", { name: "Instalar Ynara" }));

    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("en iPhone el botón muestra los pasos para agregarla al inicio", () => {
    useInstallStore.setState({ ios: true });
    render(<InstallButton />);
    expect(screen.queryByText("Elegí «Agregar a Inicio».")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Instalar Ynara" }));

    expect(screen.getByRole("heading", { name: "Instalar Ynara" })).toBeInTheDocument();
    expect(screen.getByText("Elegí «Agregar a Inicio».")).toBeInTheDocument();
  });

  it("la hoja de pasos se cierra con su botón Cerrar", () => {
    useInstallStore.setState({ ios: true });
    render(<InstallButton />);
    fireEvent.click(screen.getByRole("button", { name: "Instalar Ynara" }));

    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));

    expect(screen.queryByText("Elegí «Agregar a Inicio».")).not.toBeInTheDocument();
  });
});
