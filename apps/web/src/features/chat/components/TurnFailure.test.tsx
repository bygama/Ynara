import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OTHER_TAB_CODE, OTHER_TURN_CODE } from "../constants";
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

  it("con otra charla respondiendo lo dice, y el botón se prende en segundos", () => {
    render(
      <TurnFailure errorCode={OTHER_TURN_CODE} retryAt={Date.now() + 5000} onRetry={vi.fn()} />,
    );
    expect(screen.getByText("Ynara está respondiendo en otra charla.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reintentar (5 s)" })).toBeDisabled();
    for (let i = 0; i < 5; i += 1) act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled();
  });

  it("con esta charla respondiendo en otra pestaña, lo dice", () => {
    render(<TurnFailure errorCode={OTHER_TAB_CODE} onRetry={vi.fn()} />);
    expect(
      screen.getByText("Ynara está respondiendo esta charla en otra pestaña."),
    ).toBeInTheDocument();
  });

  it("una espera corta cuenta los segundos", () => {
    render(
      <TurnFailure errorCode="rate_limited" retryAt={Date.now() + 12_000} onRetry={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Reintentar (12 s)" })).toBeDisabled();
    expect(screen.getByText("Necesito un momento antes de seguir.")).toBeInTheDocument();
  });
});
