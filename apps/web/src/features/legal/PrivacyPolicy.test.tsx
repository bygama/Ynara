import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PrivacyPolicy } from "./PrivacyPolicy";

describe("política de privacidad", () => {
  it("tiene título, fecha y las secciones que pide la ley y Google", () => {
    render(<PrivacyPolicy />);
    expect(screen.getByRole("heading", { level: 1, name: "Política de privacidad" })).toBeVisible();
    expect(screen.getByText(/^Última actualización:/)).toBeVisible();
    for (const title of [
      "Quién es responsable",
      "Qué datos guarda",
      "Con quién los comparte",
      "Cuánto tiempo se guardan",
      "Cómo exportar y borrar tus datos",
      "Google Calendar",
      "Tus derechos",
      "Contacto",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: title })).toBeVisible();
    }
  });

  it("dice dónde exportar y borrar sin nombrar un título que solo tiene uno de los diseños", () => {
    const { container } = render(<PrivacyPolicy />);
    expect(container.textContent).toContain("entre los ajustes de tus datos");
    expect(container.textContent).not.toContain("«Datos y privacidad»");
  });

  it("declara el Uso Limitado de Google y no afirma acuerdos firmados", () => {
    const { container } = render(<PrivacyPolicy />);
    const text = container.textContent ?? "";
    expect(text).toContain("incluidos los requisitos de Uso Limitado");
    expect(text).toContain("including the Limited Use requirements");
    expect(text).toContain("todavía no firmó acuerdos de tratamiento de datos");
    expect(screen.getByRole("link", { name: /Política de Datos del Usuario/ })).toHaveAttribute(
      "href",
      "https://developers.google.com/terms/api-services-user-data-policy",
    );
  });
});
