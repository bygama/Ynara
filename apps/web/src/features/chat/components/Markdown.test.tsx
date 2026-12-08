import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CHAT_MARKDOWN_SCHEMA, Markdown } from "./Markdown";

describe("Markdown", () => {
  it("renderiza texto enriquecido y enlaces HTTPS con rel seguro", () => {
    render(
      <Markdown>{"Texto con **negrita**, `codigo` y [enlace](https://ynara.app/docs)."}</Markdown>,
    );

    expect(screen.getByText("negrita").tagName).toBe("STRONG");
    expect(screen.getByText("codigo").tagName).toBe("CODE");
    const link = screen.getByRole("link", { name: "enlace" });
    expect(link).toHaveAttribute("href", "https://ynara.app/docs");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("omite elementos de imagen en markdown", () => {
    const { container } = render(
      <Markdown>{"Hola ![foto](https://example.com/pixel.png) fin"}</Markdown>,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(CHAT_MARKDOWN_SCHEMA.tagNames).not.toContain("img");
  });

  it("descarta esquemas no permitidos en enlaces", () => {
    const { container } = render(<Markdown>{"[abrir](javascript:alert(1))"}</Markdown>);

    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBeFalsy();
  });

  it("mientras se revela, las palabras nuevas entran y las asentadas no", () => {
    const { container } = render(
      <Markdown shown={14} settled={5}>
        {"Hola che, todo bien por acá"}
      </Markdown>,
    );
    expect(container.textContent).toBe("Hola che, todo");
    const entering = [...container.querySelectorAll(".ynara-word")].map((w) => w.textContent);
    expect(entering).toEqual(["che,", "todo"]);
  });

  it("una negrita a medio llegar se dibuja cerrada, nunca con asteriscos", () => {
    const { container } = render(
      <Markdown shown={14} settled={14}>
        {"Quedan **tres tareas** hoy"}
      </Markdown>,
    );
    expect(container.textContent).toBe("Quedan tres");
    expect(container.querySelector("strong")?.textContent).toBe("tres");
  });

  it("entera, se dibuja plana: sin spans de palabras", () => {
    const { container } = render(
      <Markdown shown={9} settled={9}>
        {"Hola che."}
      </Markdown>,
    );
    expect(container.querySelector("span")).toBeNull();
  });

  it("dibuja una tabla con sus encabezados y celdas", () => {
    render(
      <Markdown>
        {"| Mes | Inflación |\n|---|---:|\n| Enero | 2,2 % |\n| Febrero | 2,4 % |"}
      </Markdown>,
    );
    const table = screen.getByRole("table");
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Mes",
      "Inflación",
    ]);
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getByRole("cell", { name: "2,4 %" })).toBeInTheDocument();
    // La tabla ancha scrollea en su propia caja, no ensancha la respuesta.
    expect(table.parentElement).toHaveClass("overflow-x-auto");
  });

  it("tacha el texto entre ~~ y dibuja las casillas de una lista de tareas deshabilitadas", () => {
    render(<Markdown>{"Plan ~~viejo~~ nuevo\n\n- [x] Comprar pan\n- [ ] Llamar a Ana"}</Markdown>);
    expect(screen.getByText("viejo").tagName).toBe("DEL");
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
    for (const box of boxes) expect(box).toBeDisabled();
  });
});
