import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type InstallPromptEvent, useInstallStore } from "@/features/install/installStore";
import { OnboardingHeader } from "./OnboardingHeader";

/** El aviso «se puede instalar» que manda el navegador. */
function installPrompt(): InstallPromptEvent {
  return Object.assign(new Event("beforeinstallprompt"), {
    prompt: vi.fn().mockResolvedValue(undefined),
    userChoice: Promise.resolve({ outcome: "dismissed" }),
  }) as InstallPromptEvent;
}

describe("OnboardingHeader", () => {
  beforeEach(() => {
    useInstallStore.setState(useInstallStore.getInitialState());
  });

  it("en el primer paso ofrece instalar Ynara", () => {
    useInstallStore.setState({ promptEvent: installPrompt() });

    render(<OnboardingHeader total={6} current={0} />);

    expect(screen.getByRole("button", { name: "Instalar Ynara" })).toBeInTheDocument();
  });

  it("en los pasos siguientes ya no lo ofrece", () => {
    useInstallStore.setState({ promptEvent: installPrompt() });

    render(<OnboardingHeader total={6} current={1} />);

    expect(screen.queryByRole("button", { name: "Instalar Ynara" })).not.toBeInTheDocument();
  });

  it("si el navegador no deja instalar, no muestra el botón", () => {
    render(<OnboardingHeader total={6} current={0} />);

    expect(screen.queryByRole("button", { name: "Instalar Ynara" })).not.toBeInTheDocument();
  });
});
