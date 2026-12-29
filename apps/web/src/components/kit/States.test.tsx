import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { EmptyState, LoadError, Meter, Skeleton } from "./States";

describe("EmptyState y LoadError", () => {
  it("vacío dice qué falta y ofrece qué hacer", () => {
    render(
      <EmptyState title="Nada agendado." action={<Button>Agendar algo</Button>}>
        Un día libre.
      </EmptyState>,
    );
    expect(screen.getByText("Nada agendado.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agendar algo" })).toBeInTheDocument();
  });

  it("«Reintentar» espera a que termine y no se manda dos veces", async () => {
    const user = userEvent.setup();
    let fail: () => void = () => {};
    const onRetry = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = () => reject(new Error("sin red"));
        }),
    );
    render(<LoadError title="No pude traer tu agenda." onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("No pude traer tu agenda.");
    const button = screen.getByRole("button", { name: "Reintentar" });
    await user.click(button);
    await user.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("aria-busy", "true");
    fail();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    await user.click(button);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });
});

describe("Skeleton y Meter", () => {
  it.each([
    "row",
    "card",
    "thread",
    "sheet",
  ] as const)("%s: se anuncia una vez y el dibujo no se lee", (kind) => {
    const { container } = render(<Skeleton kind={kind} count={2} label="Trayendo…" />);
    expect(screen.getByRole("status")).toHaveTextContent("Trayendo…");
    expect(container.firstChild).toHaveAttribute("aria-busy", "true");
    expect(container.querySelectorAll(".y-skels-item[aria-hidden]")).toHaveLength(2);
  });

  it("el medidor lleva nombre, valor leído y no se pasa del tope", () => {
    render(
      <Meter label="Chat" value={34} max={30} valueText="34 de 30" notice="Se renueva mañana." />,
    );
    const meter = screen.getByRole("meter", { name: "Chat" });
    expect(meter).toHaveAttribute("aria-valuenow", "30");
    expect(meter).toHaveAttribute("aria-valuetext", "34 de 30. Se renueva mañana.");
    expect(meter.firstElementChild).toHaveStyle({ width: "100%" });
  });

  it("puede dibujar el valor de otra forma sin cambiar lo que se lee", () => {
    render(<Meter label="Chat" value={3} max={30} valueText="3 de 30" valueNode={<b>3/30</b>} />);
    expect(screen.getByText("3/30")).toBeInTheDocument();
    expect(screen.queryByText("3 de 30")).not.toBeInTheDocument();
    expect(screen.getByRole("meter")).toHaveAttribute("aria-valuetext", "3 de 30");
  });
});
