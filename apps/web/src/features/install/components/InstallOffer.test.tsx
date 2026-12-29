import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type InstallPromptEvent, useInstallStore } from "../installStore";
import { INSTALL_OFFER_KEY } from "../useInstallOffer";
import { InstallOffer } from "./InstallOffer";

// jsdom no implementa showModal/close del <dialog> (lo usa la hoja de iPhone).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const prompt = vi.fn();
const offer = () => screen.queryByRole("region", { name: "Instalar Ynara" });

beforeEach(() => {
  localStorage.clear();
  prompt.mockReset().mockResolvedValue(undefined);
  useInstallStore.setState(useInstallStore.getInitialState());
  useInstallStore.setState({
    promptEvent: Object.assign(new Event("beforeinstallprompt"), {
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    }) as InstallPromptEvent,
  });
});

describe("InstallOffer", () => {
  it("espera al momento justo, y esperar no la gasta", () => {
    const { rerender } = render(<InstallOffer moment={false} />);
    expect(offer()).toBeNull();
    expect(localStorage.getItem(INSTALL_OFFER_KEY)).toBeNull();

    rerender(<InstallOffer moment />);
    expect(offer()).toBeInTheDocument();
  });

  it("«Instalar» abre el cartel del navegador y se va", () => {
    const onClosed = vi.fn();
    render(<InstallOffer moment onClosed={onClosed} />);
    fireEvent.click(screen.getByRole("button", { name: "Instalar" }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(offer()).toBeNull();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("«Ahora no» se recuerda: no vuelve a salir", () => {
    const { unmount } = render(<InstallOffer moment />);
    fireEvent.click(screen.getByRole("button", { name: "Ahora no" }));
    expect(offer()).toBeNull();
    unmount();

    render(<InstallOffer moment />);
    expect(offer()).toBeNull();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("aunque no la conteste, sale una sola vez", () => {
    render(<InstallOffer moment />).unmount();
    render(<InstallOffer moment />);
    expect(offer()).toBeNull();
  });

  it("en iPhone dice por qué y muestra los pasos; al cerrarlos se va", () => {
    useInstallStore.setState({ promptEvent: null, ios: true });
    render(<InstallOffer moment />);
    expect(screen.getByText(/En iPhone los avisos solo llegan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver cómo" }));
    expect(screen.getByText("Elegí «Agregar a Inicio».")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(offer()).toBeNull();
  });

  it("instalada, o en un navegador que no deja, no ofrece ni la gasta", () => {
    useInstallStore.setState({ installed: true });
    const { container } = render(<InstallOffer moment />);
    expect(container).toBeEmptyDOMElement();
    expect(localStorage.getItem(INSTALL_OFFER_KEY)).toBeNull();
  });
});
