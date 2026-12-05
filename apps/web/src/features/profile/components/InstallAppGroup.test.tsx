import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type InstallPromptEvent, useInstallStore } from "@/features/install/installStore";
import { InstallAppGroup } from "./InstallAppGroup";

// jsdom no implementa showModal/close del <dialog> (lo usa la hoja de iPhone).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe("InstallAppGroup (Tú)", () => {
  beforeEach(() => {
    useInstallStore.setState(useInstallStore.getInitialState());
  });

  it("no aparece si no hay nada para ofrecer", () => {
    const { container } = render(<InstallAppGroup />);

    expect(container).toBeEmptyDOMElement();
  });

  it("con el aviso del navegador, la fila abre su cartel de instalación", () => {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event("beforeinstallprompt"), {
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    }) as InstallPromptEvent;
    useInstallStore.setState({ promptEvent: event });
    render(<InstallAppGroup />);

    fireEvent.click(screen.getByRole("button", { name: /Instalar Ynara/ }));

    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("en iPhone la fila muestra los pasos para agregarla al inicio", () => {
    useInstallStore.setState({ ios: true });
    render(<InstallAppGroup />);
    expect(screen.queryByText("Elegí «Agregar a Inicio».")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Instalar Ynara/ }));

    expect(screen.getByText("Elegí «Agregar a Inicio».")).toBeInTheDocument();
  });
});
