import { useQuery } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";

const applyThemeColor = vi.hoisted(() => vi.fn());
vi.mock("@/config/themeColor", () => ({ applyThemeColor }));
vi.mock("@/lib/features", () => ({ FEATURES: { newDesign: true } }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  shouldEnableMocks: false,
}));

const { SessionChangedError } = await import("@/lib/api");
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
