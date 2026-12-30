import { fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Las pantallas de estado con el diseño nuevo (las de siempre, en sus propios tests). */
const flags = vi.hoisted(() => ({
  avisos: false,
  checkin: false,
  paidPlan: false,
  newDesign: true,
}));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("./fonts", () => ({ fontBody: { variable: "" }, fontDisplay: { variable: "" } }));

const { default: AppError } = await import("./(app)/error");
const { default: AppLoading } = await import("./(app)/loading");
const { default: GlobalError } = await import("./global-error");
const { default: NotFound } = await import("./not-found");
const { default: OnboardingError } = await import("./onboarding/error");

const secret = new Error("detalle con datos de la persona");

beforeEach(() => {
  flags.newDesign = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("pantallas de error", () => {
  it.each([
    ["una pantalla", AppError, "/hoy"],
    ["la bienvenida", OnboardingError, "/onboarding/auth"],
    ["la app entera", GlobalError, "/hoy"],
  ])("cuando falla %s: se anuncia, reintenta, da una salida y no muestra el error", (_, Screen, href) => {
    const reset = vi.fn();
    render(<Screen error={secret} reset={reset} />);
    expect(screen.getByRole("alert")).toContainElement(screen.getByRole("heading", { level: 1 }));
    expect(document.body).not.toHaveTextContent("detalle con datos");
    expect(screen.getByRole("link")).toHaveAttribute("href", href);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("la bienvenida con el diseño de siempre no usa el kit, que sin sus estilos sale desnudo", () => {
    flags.newDesign = false;
    const reset = vi.fn();
    const { container } = render(<OnboardingError error={secret} reset={reset} />);
    expect(container.querySelector('[class*="y-"]:not([class*="py-"])')).toBeNull();
    expect(container.querySelector(".y-btn")).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/onboarding/auth");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("una página que no existe lleva de vuelta a Hoy", () => {
    render(<NotFound />);
    expect(screen.getByRole("main")).toHaveTextContent("No encontré esta página");
    expect(screen.getByRole("link", { name: "Volver a Hoy" })).toHaveAttribute("href", "/hoy");
  });

  it("la carga muestra el esqueleto y la anuncia", () => {
    const { container } = render(<AppLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Cargando");
    expect(container.querySelector(".y-skel-body")).toHaveAttribute("aria-hidden", "true");
  });
});
