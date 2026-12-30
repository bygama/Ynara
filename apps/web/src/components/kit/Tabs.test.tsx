import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Banner, type BannerItem } from "./Banner";
import { Disclosure, Tabs } from "./Tabs";

describe("Disclosure", () => {
  it("abre y cierra con el teclado sin perder lo de adentro", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <Disclosure summary="Ver los pasos" onToggle={onToggle}>
        <input aria-label="Nota" />
      </Disclosure>,
    );
    const button = screen.getByRole("button", { name: "Ver los pasos", expanded: false });
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.tab();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("textbox", { name: "Nota" }));
    await user.paste("hola");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(screen.getByRole("textbox")).toHaveValue("hola");
    expect(onToggle.mock.calls.map((c) => c[0])).toEqual([true, false, true]);
  });

  it("con `open` la maneja quien la usa, sin volver a montar lo de adentro", async () => {
    const onToggle = vi.fn();
    const tree = (open: boolean) => (
      <Disclosure summary="Más" open={open} onToggle={onToggle}>
        <input aria-label="Nota" defaultValue="hola" />
      </Disclosure>
    );
    const { rerender } = render(tree(true));
    const input = screen.getByRole("textbox");
    await userEvent.click(screen.getByRole("button", { name: "Más" }));
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(input).toBeVisible();
    rerender(tree(false));
    expect(input).not.toBeVisible();
    rerender(tree(true));
    expect(screen.getByRole("textbox")).toBe(input);
  });
});

describe("Tabs", () => {
  it("una parada de Tab, las flechas cambian y el panel lleva el nombre", async () => {
    const user = userEvent.setup();
    function Demo() {
      const [value, setValue] = useState<"a" | "b" | "c">("a");
      return (
        <Tabs
          label="Vos"
          value={value}
          onChange={setValue}
          tabs={[
            { value: "a", label: "Cuenta", content: "Tu mail" },
            { value: "b", label: "Avisos", content: "Cuándo" },
            { value: "c", label: "Datos", content: "Exportar" },
          ]}
        />
      );
    }
    render(<Demo />);
    expect(screen.getByRole("tablist", { name: "Vos" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Cuenta" })).toHaveTextContent("Tu mail");
    await user.tab();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Datos", selected: true })).toHaveFocus();
    await user.keyboard("{Home}{ArrowRight}");
    expect(screen.getByRole("tabpanel", { name: "Avisos" })).toHaveTextContent("Cuándo");
    await user.tab();
    expect(document.body).toHaveFocus();
  });
});

describe("Banner", () => {
  it("muestra uno solo, el más importante, y anuncia el cambio", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const dismiss = vi.fn();
    const offline: BannerItem = { id: "red", text: "Estás sin conexión.", tone: "error" };
    const paused: BannerItem = {
      id: "memoria",
      text: "La memoria está en pausa.",
      action: { label: "Reanudar", run },
      onDismiss: dismiss,
    };
    const { rerender } = render(<Banner items={[null, false]} />);
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();
    rerender(<Banner items={[offline, paused]} />);
    // El mismo nodo: un lector solo anuncia lo que cambia adentro de uno que ya estaba.
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Estás sin conexión.");
    expect(screen.queryByText("La memoria está en pausa.")).not.toBeInTheDocument();
    rerender(<Banner items={[null, paused]} />);
    await user.click(screen.getByRole("button", { name: "Reanudar" }));
    await user.click(screen.getByRole("button", { name: "Cerrar el aviso" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});
