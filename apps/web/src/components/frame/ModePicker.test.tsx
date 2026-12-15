import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useAutoModeStore } from "@/features/chat/autoMode";
import { useActiveModeStore } from "@/stores/mode";
import { ModePicker } from "./ModePicker";

beforeEach(() => {
  useAutoModeStore.setState({ enabled: false });
  useActiveModeStore.getState().reset();
});

describe("ModePicker", () => {
  it("dice el modo con su nombre a la vista", () => {
    render(<ModePicker value="productividad" />);
    const button = screen.getByRole("button", { name: /^Modo Productividad/ });
    expect(button).toHaveTextContent("Productividad");
  });

  it("compacto (el compositor en el celular): solo el diamante, el nombre queda accesible", () => {
    render(<ModePicker value="productividad" compact />);
    const button = screen.getByRole("button", { name: /^Modo Productividad/ });
    // Nada de «Producti…» cortado: no hay texto a la vista.
    expect(button).toHaveTextContent("");
    expect(button).toHaveClass("is-compact");
  });

  it("compacto con «Automático»: el nombre accesible dice el modo de ahora", () => {
    useAutoModeStore.setState({ enabled: true });
    render(<ModePicker value="auto" compact />);
    expect(
      screen.getByRole("button", { name: /^Modo automático, ahora .+\. Cambiar$/ }),
    ).toHaveTextContent("");
  });
});
