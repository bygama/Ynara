import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type InstallPromptEvent, useInstallStore } from "../installStore";
import { DownloadView } from "./DownloadView";

function installPrompt() {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event("beforeinstallprompt"), {
    prompt,
    userChoice: Promise.resolve({ outcome: "dismissed" }),
  }) as InstallPromptEvent;
  return { event, prompt };
}

describe("DownloadView (/descargar)", () => {
  beforeEach(() => {
    useInstallStore.setState(useInstallStore.getInitialState());
  });

  it("en Android, «Instalar Ynara» abre el cartel del navegador", () => {
    const { event, prompt } = installPrompt();
    useInstallStore.setState({ promptEvent: event });
    render(<DownloadView />);

    fireEvent.click(screen.getByRole("button", { name: "Instalar Ynara" }));

    expect(prompt).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "O usala en el navegador" })).toHaveAttribute(
      "href",
      "/",
    );
  });

  it("en iPhone muestra los pasos de Safari, sin botón", () => {
    useInstallStore.setState({ ios: true });
    render(<DownloadView />);

    expect(screen.getByText("Elegí «Agregar a Inicio».")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Instalar Ynara" })).not.toBeInTheDocument();
  });

  it("ya instalada, ofrece abrirla", () => {
    useInstallStore.setState({ installed: true });
    render(<DownloadView />);

    expect(screen.getByText("Ya la tenés instalada.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir Ynara" })).toHaveAttribute("href", "/");
  });

  it("en la computadora, pide abrirla desde el celular", () => {
    render(<DownloadView />);

    expect(screen.getByText(/Abrí esta página en el celular/)).toBeInTheDocument();
  });
});
