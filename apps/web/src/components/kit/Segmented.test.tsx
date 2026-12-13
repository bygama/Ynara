import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Segmented } from "./Segmented";

const OPTIONS = [
  { value: "light", label: "Marfil" },
  { value: "dark", label: "Noche" },
  { value: "system", label: "Sistema" },
] as const;

function Harness() {
  const [value, setValue] = useState<(typeof OPTIONS)[number]["value"]>("light");
  return <Segmented label="Tema" options={OPTIONS} value={value} onChange={setValue} />;
}

describe("Segmented", () => {
  it("es un radiogroup con la opción elegida marcada y en el orden de tabulación", () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Tema" })).toBeInTheDocument();
    const marfil = screen.getByRole("radio", { name: "Marfil" });
    expect(marfil).toHaveAttribute("aria-checked", "true");
    expect(marfil).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Noche" })).toHaveAttribute("tabindex", "-1");
  });

  it("elegir con un toque mueve el marcador", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("radio", { name: "Sistema" }));
    expect(screen.getByRole("radio", { name: "Sistema" })).toHaveAttribute("aria-checked", "true");
    const group = screen.getByRole("radiogroup");
    expect(group.style.getPropertyValue("--i")).toBe("2");
  });

  it("si el valor no es una de las opciones, la primera queda tabulable", () => {
    render(
      <Segmented
        label="Tema"
        options={OPTIONS}
        value={"otro" as (typeof OPTIONS)[number]["value"]}
        onChange={() => {}}
      />,
    );
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    expect(radios.every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("las flechas cambian la elección y llevan el foco", async () => {
    render(<Harness />);
    screen.getByRole("radio", { name: "Marfil" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    const noche = screen.getByRole("radio", { name: "Noche" });
    expect(noche).toHaveAttribute("aria-checked", "true");
    expect(noche).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Sistema" })).toHaveAttribute("aria-checked", "true");
  });
});
