import { render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { describe, expect, it, vi } from "vitest";
import { isNavItemActive } from "./nav-items";

// Pathname controlable por test. El prefijo `mock` lo habilita dentro del
// factory hoisteado de vi.mock.
let mockPathname = "/hoy";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));
// next/link → <a> plano: en jsdom no necesitamos el router context real.
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// Import después de los mocks.
const { MobileTabBar } = await import("./AppNav");

describe("isNavItemActive", () => {
  it("matchea la ruta exacta", () => {
    expect(isNavItemActive("/hoy", "/hoy")).toBe(true);
  });

  it("matchea sub-rutas que cuelgan del href", () => {
    expect(isNavItemActive("/chat/abc-123", "/chat")).toBe(true);
  });

  it("no matchea prefijos que no son segmento de ruta", () => {
    // /hoyx no debe activar /hoy.
    expect(isNavItemActive("/hoyx", "/hoy")).toBe(false);
  });

  it("no matchea rutas ajenas", () => {
    expect(isNavItemActive("/agenda", "/hoy")).toBe(false);
  });
});

describe("MobileTabBar", () => {
  it("renderiza las 4 tabs", () => {
    mockPathname = "/hoy";
    render(<MobileTabBar />);
    const nav = screen.getByRole("navigation", { name: "Navegación principal" });
    expect(within(nav).getByRole("link", { name: "Hoy" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Chat" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Agenda" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Vos" })).toBeInTheDocument();
  });

  it("sigue teniendo Vos (la barra lateral lo cubre con el perfil, la móvil no)", () => {
    mockPathname = "/tu";
    render(<MobileTabBar />);
    expect(screen.getByRole("link", { name: "Vos" })).toHaveAttribute("aria-current", "page");
  });

  // En el celular, Memoria y Buscar no tienen pestaña propia: se entra desde Vos.
  it.each([
    "/memoria",
    "/memoria/semantic/0193f010-0000-7000-8000-000000000001",
    "/buscar",
  ])("en %s marca Vos, que es de donde cuelga", (path) => {
    mockPathname = path;
    render(<MobileTabBar />);
    expect(screen.getByRole("link", { name: "Vos" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Hoy" })).not.toHaveAttribute("aria-current");
  });

  it("el nombre de cada pestaña va en la letra chica de la escala, sin tamaños sueltos", () => {
    mockPathname = "/hoy";
    render(<MobileTabBar />);
    for (const name of ["Hoy", "Chat", "Agenda", "Vos"]) {
      const label = within(screen.getByRole("link", { name })).getByText(name);
      expect(label).toHaveClass("text-body-sm");
      expect(label.className).not.toMatch(/\btext-(xs|sm|\[)/);
    }
  });

  it("marca aria-current='page' sólo en la tab activa", () => {
    mockPathname = "/chat/sesion-1";
    render(<MobileTabBar />);
    expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Hoy" })).not.toHaveAttribute("aria-current");
  });
});
