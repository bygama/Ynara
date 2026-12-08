import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { ChatHeader } = await import("./ChatHeader");

beforeEach(() => {
  push.mockClear();
});

describe("ChatHeader", () => {
  it("no repite la navegación: sin flecha de volver (la llevan las barras)", () => {
    render(<ChatHeader mode="estudio" />);
    expect(screen.queryByRole("button", { name: /volver al inicio/i })).toBeNull();
  });

  it("no elige el modo: eso va en el campo de escritura", () => {
    render(<ChatHeader mode="estudio" />);
    expect(screen.queryByRole("button", { name: /cambiar de modo/i })).toBeNull();
  });

  it("el orbe pausa su latido mientras Ynara responde: la línea del turno es lo que se mueve", () => {
    const { container, rerender } = render(<ChatHeader mode="estudio" busy={false} />);
    const core = () => container.querySelector<HTMLElement>(".anim-orb-core");
    expect(core()?.style.animationPlayState).toBe("");
    rerender(<ChatHeader mode="estudio" busy />);
    expect(core()?.style.animationPlayState).toBe("paused");
    // El ritmo no se acelera: la cabecera no dice «pensando», lo dice el turno.
    expect(
      container
        .querySelector<HTMLElement>('[style*="--orb-beat"]')
        ?.style.getPropertyValue("--orb-beat"),
    ).toBe("4200ms");
  });
});
