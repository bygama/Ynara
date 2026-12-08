import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnFailure } from "./TurnFailure";

describe("TurnFailure — esperas", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // 21:30 hora local.
    vi.setSystemTime(new Date(2025, 11, 8, 21, 30));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("el tope diario dice a qué hora se sigue y no cuenta horas", () => {
    const midnight = new Date(2025, 11, 9, 0, 0).getTime();
    render(<TurnFailure errorCode="daily_limit_reached" retryAt={midnight} onRetry={vi.fn()} />);

    expect(
      screen.getByText("Llegaste al límite de hoy. Podés seguir desde las 00:00."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("una espera larga aparece con su botón recién en los últimos 5 minutos", () => {
    const at = Date.now() + 6 * 60 * 1000;
    render(<TurnFailure errorCode="rate_limited" retryAt={at} onRetry={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Probá de nuevo a las 21:36\./)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(screen.getByRole("button", { name: "Reintentar (5 min)" })).toBeDisabled();
  });

  it("una espera corta cuenta los segundos", () => {
    render(
      <TurnFailure errorCode="rate_limited" retryAt={Date.now() + 12_000} onRetry={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Reintentar (12 s)" })).toBeDisabled();
    expect(screen.getByText("Necesito un momento antes de seguir.")).toBeInTheDocument();
  });
});
