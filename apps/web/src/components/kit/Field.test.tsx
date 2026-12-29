import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignupRequestSchema } from "@ynara/shared-schemas";
import { useRef } from "react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChipGroup } from "./Chip";
import { Field, focusFirstError, Input, Textarea } from "./Field";
import { PASSWORD_REQUIREMENTS, PasswordField } from "./PasswordField";

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
});

describe("Input y Textarea", () => {
  it("la etiqueta es el nombre y la ayuda la descripción; con error, el error", () => {
    const { rerender } = render(<Input label="Mail" hint="El de tu cuenta" />);
    const input = screen.getByRole("textbox", { name: "Mail" });
    expect(input).toHaveAccessibleDescription("El de tu cuenta");
    expect(input).not.toHaveAttribute("aria-invalid");
    rerender(<Input label="Mail" hint="El de tu cuenta" error="Falta la arroba." />);
    expect(input).toHaveAccessibleDescription("Falta la arroba.");
    expect(input).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("Falta la arroba.");
  });

  it("el contador sigue lo escrito, avisa cerca del final y no corta", async () => {
    const user = userEvent.setup();
    render(<Textarea label="Nota" counter={12} />);
    const box = screen.getByRole("textbox", { name: "Nota" });
    expect(screen.getByText("0 / 12")).toBeInTheDocument();
    await user.click(box);
    await user.paste("mañana 😀");
    expect(screen.getByText("8 / 12")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Te quedan 4");
    await user.paste("mañana");
    expect(box).toHaveValue("mañana 😀mañana");
    expect(screen.getByRole("status")).toHaveTextContent("Te pasaste por 2");
  });

  it("con React Hook Form: registra, valida y lleva el foco al primer error", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    const animate = vi.fn();
    Element.prototype.animate = animate as unknown as Element["animate"];
    function Demo() {
      const ref = useRef<HTMLFormElement>(null);
      const { register, handleSubmit, formState } = useForm<{ name: string; mail: string }>({
        shouldFocusError: false,
        defaultValues: { name: "Ana", mail: "" },
      });
      return (
        <form
          ref={ref}
          onSubmit={handleSubmit(saved, () => focusFirstError(ref.current, { reduced: false }))}
        >
          <Input label="Nombre" counter={40} {...register("name")} />
          <Input
            label="Mail"
            error={formState.errors.mail?.message}
            {...register("mail", { required: "Escribí tu mail." })}
          />
          <button type="submit">Guardar</button>
        </form>
      );
    }
    render(<Demo />);
    expect(screen.getByRole("textbox", { name: "Nombre" })).toHaveValue("Ana");
    expect(screen.getByText("3 / 40")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    const mail = screen.getByRole("textbox", { name: "Mail" });
    await waitFor(() => expect(mail).toHaveFocus());
    expect(mail).toHaveAccessibleDescription("Escribí tu mail.");
    expect(animate).toHaveBeenCalled();
    await user.paste("ana@ejemplo.com");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(saved.mock.calls[0]?.[0]).toEqual({ name: "Ana", mail: "ana@ejemplo.com" });
  });

  it("focusFirstError con menos movimiento enfoca y no anima; en un grupo va al que tiene el Tab", async () => {
    const animate = vi.fn();
    Element.prototype.animate = animate as unknown as Element["animate"];
    const { container } = render(
      <Field label="Modo" error="Elegí uno." group>
        {(c) => (
          <ChipGroup
            {...c}
            options={[
              { value: "a", label: "Estudio" },
              { value: "b", label: "Vida" },
            ]}
            value="b"
            onChange={() => {}}
          />
        )}
      </Field>,
    );
    act(() => focusFirstError(container, { reduced: true }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Vida" })).toHaveFocus());
    expect(screen.getByRole("radiogroup", { name: "Modo" })).toHaveAccessibleDescription(
      "Elegí uno.",
    );
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("PasswordField", () => {
  it("los requisitos dicen lo mismo que el contrato del registro", () => {
    const rule = SignupRequestSchema.shape.password;
    for (const text of [
      "canela2027",
      "canela202",
      "canelacanela",
      "1234567890",
      "ñandú12345",
      "",
    ]) {
      const all = PASSWORD_REQUIREMENTS.every((r) => r.met(text));
      expect(all, text).toBe(rule.safeParse(text).success);
    }
  });

  it("marca los requisitos mientras se escribe", async () => {
    const user = userEvent.setup();
    render(<PasswordField label="Contraseña" requirements={PASSWORD_REQUIREMENTS} />);
    const input = screen.getByLabelText("Contraseña");
    const rows = () => screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(rows()).toEqual([
      "Al menos 10 caracteres, falta",
      "Una letra, falta",
      "Un número, falta",
    ]);
    await user.click(input);
    await user.paste("canela");
    expect(rows()).toEqual([
      "Al menos 10 caracteres, falta",
      "Una letra, listo",
      "Un número, falta",
    ]);
    await user.paste("2027");
    expect(screen.getByText("La contraseña cumple con todo.")).toBeInTheDocument();
  });

  it("se ve y se oculta con el teclado sin perder lo escrito", async () => {
    const user = userEvent.setup();
    render(<PasswordField label="Contraseña" />);
    const input = screen.getByLabelText("Contraseña");
    expect(input).toHaveAttribute("type", "password");
    await user.click(input);
    await user.paste("canela");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveValue("canela");
    expect(input).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Ocultar la contraseña" }));
    expect(input).toHaveAttribute("type", "password");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("avisa que está Bloq Mayús y deja de avisar al salir", async () => {
    const user = userEvent.setup();
    render(<PasswordField label="Contraseña" />);
    await user.click(screen.getByLabelText("Contraseña"));
    await user.keyboard("{CapsLock}a");
    expect(screen.getByRole("status")).toHaveTextContent("Bloq Mayús activado");
    await user.click(document.body);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});
