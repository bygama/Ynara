import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoModeStore } from "@/features/chat/autoMode";
import { useChatStore } from "@/features/chat/store";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

// jsdom no implementa showModal/close del <dialog> (igual que Sheet.test).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const { ChatHome } = await import("./ChatHome");

beforeEach(() => {
  push.mockClear();
  useChatStore.getState().reset();
  useActiveModeStore.getState().reset();
  useUserStore.getState().setInterestedModes([]);
  useAutoModeStore.setState({ enabled: false });
});

describe("ChatHome", () => {
  it("muestra el título y la acción de nueva conversación (sin muro de modos)", () => {
    render(<ChatHome />);
    expect(screen.getByRole("heading", { name: /de qué hablamos/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /nueva conversación/i })).toBeInTheDocument();
  });

  it("arranca la conversación en el modo activo (default) y navega", () => {
    render(<ChatHome />);
    fireEvent.click(screen.getByRole("button", { name: /nueva conversación/i }));

    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions).toHaveLength(1);
    // Sin override ni modos de interés, el activo es el default de marca.
    expect(sessions[0]?.mode).toBe("productividad");
    expect(push).toHaveBeenCalledWith(`/chat/${sessions[0]?.id}`);
  });

  it("usa el modo activo elegido en el picker global", () => {
    useActiveModeStore.getState().setMode("estudio");
    render(<ChatHome />);
    fireEvent.click(screen.getByRole("button", { name: /nueva conversación/i }));

    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions[0]?.mode).toBe("estudio");
  });

  it("el chip abre el picker de modos (arranca cerrado)", () => {
    render(<ChatHome />);
    expect(
      screen.queryByRole("heading", { name: /elegí cómo te acompaño/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /cambiar de modo/i }));
    expect(screen.getByRole("heading", { name: /elegí cómo te acompaño/i })).toBeInTheDocument();
  });
});

describe("ChatHome — modo automático (ADR-035)", () => {
  it("con el flag prendido, la conversación nueva arranca en «Automático»", () => {
    useAutoModeStore.setState({ enabled: true });
    render(<ChatHome />);
    expect(screen.getByRole("button", { name: "Modo Automático. Cambiar de modo" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /nueva conversación/i }));
    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions[0]).toMatchObject({ mode: "productividad", requestMode: "auto" });
  });

  it("elegir un modo en la hoja apaga «Automático» para las nuevas", () => {
    useAutoModeStore.setState({ enabled: true });
    render(<ChatHome />);
    fireEvent.click(screen.getByRole("button", { name: /cambiar de modo/i }));
    fireEvent.click(screen.getByText("Estudio", { exact: true }).closest("button") as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: /nueva conversación/i }));

    const sessions = Object.values(useChatStore.getState().sessions);
    expect(sessions[0]?.mode).toBe("estudio");
    expect(sessions[0]?.requestMode).toBeUndefined();
  });

  it("con el flag apagado nada cambia: ni «Automático» en la hoja ni sesión automática", () => {
    render(<ChatHome />);
    expect(
      screen.getByRole("button", { name: "Modo Productividad. Cambiar de modo" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /cambiar de modo/i }));
    expect(screen.queryByText("Automático")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /nueva conversación/i }));
    expect(Object.values(useChatStore.getState().sessions)[0]?.requestMode).toBeUndefined();
  });
});

describe("ChatHome — borrar la última conversación", () => {
  it("el foco va a «Nueva conversación», no se cae a la página", async () => {
    const user = userEvent.setup();
    const id = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(id, "la única");
    render(<ChatHome />);

    await user.click(screen.getByRole("button", { name: "Opciones de «la única»" }));
    const sheet = screen.getByRole("dialog");
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /nueva conversación/i })).toHaveFocus(),
    );
  });
});
