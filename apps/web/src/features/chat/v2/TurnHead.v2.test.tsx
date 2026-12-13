import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Con el diseño nuevo prendido (el interruptor se lee al compilar).
vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));

const { TurnHead } = await import("../components/TurnHead");

describe("TurnHead con el diseño nuevo", () => {
  it("mientras piensa, el diamante gira («thinking») y dice el paso en curso", async () => {
    render(
      <TurnHead
        modeId="productividad"
        running
        activity={{ kind: "step", tool: "calendar.list_events", at: Date.now() }}
        reasoning={null}
      />,
    );
    // La cabecera sostiene cada cambio un instante antes de decirlo.
    expect(await screen.findByText("Mirando tu agenda")).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "thinking"),
    );
  });

  it("al terminar queda quieto («rest») con su registro, y el razonamiento plegado", () => {
    render(
      <TurnHead
        modeId="productividad"
        running={false}
        activity={{ kind: "writing" }}
        reasoning="Primero miro la agenda."
        steps={[{ tool: "calendar.list_events", status: "done" }]}
        workMs={2400}
      />,
    );
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "rest");
    const record = screen.getByRole("button", { name: /Pensó/ });
    expect(record).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Primero miro la agenda.")).not.toBeVisible();
  });
});
