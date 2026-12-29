import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { useAutoModeStore } from "../autoMode";
import { useChatStore } from "../store";
import { ChatHomeV2 } from "./ChatHomeV2";
import { COMPOSER_LABEL } from "./Composer";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/chat",
}));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get: () => Promise.reject(new Error("sin red")) },
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  push.mockReset();
  localStorage.clear();
  useChatStore.getState().reset();
  useAutoModeStore.setState({ enabled: false });
  useActiveModeStore.getState().reset();
  useActiveModeStore.getState().setMode("vida");
  useUserStore.setState({ userId: "ana" });
});

const renderHome = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ChatHomeV2 />
      </ToastProvider>
    </QueryClientProvider>,
  );
const field = () => screen.getByRole("textbox", { name: COMPOSER_LABEL });

describe("ChatHomeV2", () => {
  it("la sugerencia que agenda completa el campo con su modo, sin mandar nada", async () => {
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: /Agendame el dentista/ }));
    expect(field()).toHaveValue("Agendame el dentista mañana a las 19");
    expect(field()).toHaveFocus();
    expect(useActiveModeStore.getState().mode).toBe("productividad");
    expect(push).not.toHaveBeenCalled();
    expect(useChatStore.getState().sessions).toEqual({});
  });

  it("las otras salen de una", async () => {
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: /Recomendame una serie/ }));
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/chat\//));
  });

  it("lo escrito y no mandado vuelve, y solo a la misma cuenta", () => {
    const first = renderHome();
    fireEvent.change(field(), { target: { value: "una idea a medias" } });
    first.unmount();
    const second = renderHome();
    expect(field()).toHaveValue("una idea a medias");
    second.unmount();
    useUserStore.setState({ userId: "beto" });
    renderHome();
    expect(field()).toHaveValue("");
  });

  it("los atajos andan acá: «?» los muestra y «/» lleva al campo", () => {
    renderHome();
    fireEvent.keyDown(document.body, { key: "/" });
    expect(field()).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(screen.getByRole("dialog", { name: /atajos/i })).toBeInTheDocument();
  });
});
