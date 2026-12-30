import { useMutation, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";

const applyThemeColor = vi.hoisted(() => vi.fn());
vi.mock("@/config/themeColor", () => ({ applyThemeColor }));
vi.mock("@/lib/features", () => ({ FEATURES: { newDesign: true } }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  shouldEnableMocks: false,
}));

const { api, SessionChangedError } = await import("@/lib/api");
const { submitOnboarding } = await import("@ynara/core/features/onboarding");
const { useOnboardingStore } = await import("@/features/onboarding/store");
const { useUserStore } = await import("@/stores/user");
const { Providers } = await import("./providers");

afterEach(() => {
  FEATURES.newDesign = true;
  applyThemeColor.mockClear();
});

describe("Providers", () => {
  it("el color de la barra del navegador lo maneja solo el diseño nuevo", () => {
    render(<Providers>nada</Providers>).unmount();
    expect(applyThemeColor).toHaveBeenCalled();
    applyThemeColor.mockClear();
    FEATURES.newDesign = false;
    render(<Providers>nada</Providers>);
    expect(applyThemeColor).not.toHaveBeenCalled();
  });

  it("un pedido que se canceló porque cambió la cuenta no se repite", async () => {
    const ask = vi.fn().mockRejectedValue(new SessionChangedError());
    function Probe() {
      return <p>{useQuery({ queryKey: ["prueba"], queryFn: ask }).status}</p>;
    }
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    await waitFor(() => expect(screen.getByText("error")).toBeInTheDocument());
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("un 401 cierra la sesión solo si es la suya", () => {
  const unauthorized = () =>
    new Response("{}", { status: 401, headers: { "Content-Type": "application/json" } });

  /** Un pedido de la sesión y otro con el token escrito, como el de «Contame de vos». */
  function Probe() {
    const own = useMutation({ mutationFn: () => api.get("/v1/tasks") });
    const explicit = useMutation({
      mutationFn: (authedToken: string) =>
        submitOnboarding({
          draft: {
            ...useOnboardingStore.getInitialState(),
            displayName: "Ana",
            interestedModes: ["vida"],
            authedToken,
          },
          a11y: { textSize: "md", highContrast: false, motion: "auto" },
        }),
    });
    return (
      <>
        <button type="button" onClick={() => own.mutate()}>
          Propio
        </button>
        <button type="button" onClick={() => explicit.mutate("a1")}>
          Con token
        </button>
      </>
    );
  }

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/onboarding");
    useUserStore.getState().setAuth({ userId: "a", token: "a1", refreshToken: "a-r1" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useUserStore.getState().reset();
  });

  it.each([
    ["Propio", true, /tasks|refresh/],
    ["Propio", false, /tasks|refresh/],
    ["Con token", true, /onboarding/],
    ["Con token", false, /onboarding/],
  ])("«%s», con el diseño nuevo en %s: la cierra", async (name, newDesign, rejected) => {
    FEATURES.newDesign = newDesign;
    // Solo el suyo: otro pedido de la app no puede ser el que la cierre.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        rejected.test(url) ? Promise.resolve(unauthorized()) : new Promise(() => {}),
      ),
    );
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(useUserStore.getState().token).toBeNull());
  });

  it("el de una cuenta que ya salió no cierra la de la que entró", async () => {
    let answer: () => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = () => resolve(unauthorized());
          }),
      ),
    );
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Con token" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => {
      useUserStore.getState().reset();
      useUserStore.getState().setAuth({ userId: "b", token: "b1", refreshToken: "b-r1" });
    });
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(useUserStore.getState()).toMatchObject({ userId: "b", token: "b1" });
    expect(localStorage.getItem("ynara.session-ended")).toBeNull();
  });
});
