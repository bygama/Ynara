import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pathname = vi.hoisted(() => ({ current: "/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("./AdminMenu", () => ({ AdminMenu: () => null }));

const { Topbar } = await import("./Topbar");

beforeEach(() => {
  pathname.current = "/";
});

describe("Topbar", () => {
  it("muestra el rango global en las demás pantallas", () => {
    render(<Topbar />);
    expect(screen.getByRole("radiogroup", { name: "Rango temporal" })).toBeInTheDocument();
  });

  it("no lo muestra en Consumo, que tiene su propio período", () => {
    pathname.current = "/consumo";
    render(<Topbar />);
    expect(screen.queryByRole("radiogroup", { name: "Rango temporal" })).not.toBeInTheDocument();
  });
});
