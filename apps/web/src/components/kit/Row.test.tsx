import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Row, RowList } from "./Row";

describe("Row", () => {
  it("es enlace, botón, casilla o dato según lo que recibe", async () => {
    const onClick = vi.fn();
    const onCheck = vi.fn();
    render(
      <RowList label="Pendientes">
        <Row title="Ayer" sub="3 mensajes" href="/chat/1" current />
        <Row title="Posponer" onClick={onClick} />
        <Row title="Comprar pan" checked onClick={onCheck} />
        <Row title="Versión" trailing={<span>2</span>} />
        {null}
      </RowList>,
    );
    const list = screen.getByRole("list", { name: "Pendientes" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByRole("link", { name: /Ayer/ })).toHaveAttribute("aria-current", "page");
    await userEvent.click(screen.getByRole("button", { name: "Posponer" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Comprar pan", checked: true }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it("los botones de al lado quedan afuera de la fila y no la tocan", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const onDelete = vi.fn();
    render(
      <Row
        title="Dentista"
        onClick={onClick}
        actions={
          <button type="button" onClick={onDelete}>
            Borrar
          </button>
        }
      />,
    );
    await user.tab();
    expect(screen.getByRole("button", { name: "Dentista" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });
});
