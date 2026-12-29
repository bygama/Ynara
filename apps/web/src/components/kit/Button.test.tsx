import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button, ButtonLink } from "./Button";

describe("Button", () => {
  it("no manda el formulario salvo que se pida", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button>Cancelar</Button>
        <Button type="submit" variant="primary">
          Guardar
        </Button>
      </form>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each([
    "loading",
    "done",
  ] as const)("%s: ni el clic ni el Enter de un campo vuelven a mandar", async (state) => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClick = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Mail" />
        <Button type="submit" state={state} onClick={onClick}>
          Guardar
        </Button>
      </form>,
    );
    await userEvent.click(screen.getByRole("button"));
    await userEvent.type(screen.getByRole("textbox"), "{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("cargando conserva el nombre y el foco, y anuncia cada paso", () => {
    const { rerender } = render(<Button state="idle">Guardar</Button>);
    const button = screen.getByRole("button", { name: "Guardar" });
    button.focus();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    rerender(
      <Button state="loading" loadingText="Guardando…">
        Guardar
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Guardar" })).toHaveFocus();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Guardando…");
    rerender(
      <Button state="done" doneText="Guardado.">
        Guardar
      </Button>,
    );
    expect(button).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("status")).toHaveTextContent("Guardado.");
  });

  it("como enlace es un enlace, con el mismo aspecto", () => {
    render(
      <ButtonLink href="/memoria" size="sm">
        Ver
      </ButtonLink>,
    );
    const link = screen.getByRole("link", { name: "Ver" });
    expect(link).toHaveAttribute("href", "/memoria");
    expect(link).toHaveClass("y-btn", "y-btn-ghost", "y-btn-sm");
  });

  it("deshabilitado no responde", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Guardar
      </Button>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
  });
});
