import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toast } from "./Toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe("Toast", () => {
  it("visible entra con la animación de entrada", () => {
    render(<Toast message="Guardado" visible onDismiss={() => {}} duration={0} />);
    const box = screen.getByText("Guardado").parentElement as HTMLElement;
    expect(box.className).toContain("anim-toast-in");
  });

  it("en teléfono queda arriba de la barra de abajo y no se encoge a medio ancho", () => {
    render(<Toast message="Tarea borrada." visible onDismiss={() => {}} duration={0} />);
    const wrapper = screen.getByText("Tarea borrada.").parentElement?.parentElement as HTMLElement;
    // jsdom no calcula layout: se cuida la clase. La caja se verificó en Chromium a 390 y 360 px.
    expect(wrapper.className).toContain("bottom-[calc(4.5rem_+_env(safe-area-inset-bottom))]");
    expect(wrapper.className).toContain("lg:bottom-6");
    expect(wrapper.className).toContain("w-max");
  });

  it("el aviso se lee entero cuando cambia una parte", () => {
    render(<Toast message="Guardado" visible onDismiss={() => {}} duration={0} />);
    expect(screen.getByRole("status")).toHaveAttribute("aria-atomic", "true");
  });

  it("auto-dismiss llama onDismiss tras la duración", () => {
    const onDismiss = vi.fn();
    render(<Toast message="Hola" visible onDismiss={onDismiss} duration={3000} />);
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("al ocultar, anima la salida y desmonta recién después de 200ms", () => {
    const { rerender } = render(<Toast message="Chau" visible onDismiss={() => {}} duration={0} />);
    expect(screen.getByText("Chau")).toBeDefined();

    rerender(<Toast message="Chau" visible={false} onDismiss={() => {}} duration={0} />);
    // sigue montado, ahora con la animación de salida
    const box = screen.getByText("Chau").parentElement as HTMLElement;
    expect(box.className).toContain("anim-toast-out");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText("Chau")).toBeNull();
  });

  it("no renderiza nada si nunca fue visible", () => {
    render(<Toast message="Invisible" visible={false} onDismiss={() => {}} />);
    expect(screen.queryByText("Invisible")).toBeNull();
  });

  it("el texto de cada relleno usa su token on-*, que Noche invierte (nunca blanco sobre marfil)", () => {
    const cases = [
      ["info", "--color-on-ink"],
      ["error", "--color-on-error"],
    ] as const;
    for (const [variant, token] of cases) {
      const { unmount } = render(
        <Toast message={variant} visible onDismiss={() => {}} duration={0} variant={variant} />,
      );
      const box = screen.getByText(variant).parentElement as HTMLElement;
      expect(box.className).toContain(`text-[var(${token})]`);
      unmount();
    }
  });

  it("con una acción, muestra su botón dentro del aviso y lo dispara", () => {
    const onClick = vi.fn();
    render(
      <Toast
        message="Tarea borrada."
        visible
        onDismiss={() => {}}
        duration={0}
        action={{ label: "Deshacer", onClick }}
      />,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Tarea borrada.");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("mientras sale, la acción queda deshabilitada y no se dispara", () => {
    const onClick = vi.fn();
    const action = { label: "Deshacer", onClick };
    const { rerender } = render(
      <Toast message="Tarea borrada." visible onDismiss={() => {}} duration={0} action={action} />,
    );
    rerender(
      <Toast
        message="Tarea borrada."
        visible={false}
        onDismiss={() => {}}
        duration={0}
        action={action}
      />,
    );

    const button = screen.getByRole("button", { name: "Deshacer" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
