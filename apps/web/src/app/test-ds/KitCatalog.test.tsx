import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit";
import { useA11yStore } from "@/stores/a11y";
import { useThemeStore } from "@/stores/theme";
import { KitCatalog } from "./KitCatalog";

const features = vi.hoisted(() => ({ newDesign: true }));
vi.mock("@/lib/features", () => ({ FEATURES: features }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  act(() => {
    useThemeStore.getState().reset();
    useA11yStore.getState().reset();
  });
  localStorage.clear();
  vi.unstubAllEnvs();
});

const setup = () =>
  render(
    <ToastProvider>
      <KitCatalog logos={<p>Marcas</p>} />
    </ToastProvider>,
  );

describe("catálogo del kit", () => {
  it("cambia entre Marfil y Noche con un botón de nombre fijo", async () => {
    act(() => useThemeStore.setState({ theme: "light" }));
    setup();
    const button = screen.getByRole("button", { name: "Cambiar tema" });
    expect(button).toHaveTextContent("Tema: Marfil");
    await userEvent.click(button);
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(button).toHaveTextContent("Tema: Noche");
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  it("todo control tiene nombre y los ids no se repiten", () => {
    const { container } = setup();
    const roles = ["button", "link", "textbox", "combobox", "checkbox", "radio", "switch"] as const;
    for (const role of roles) {
      const all = screen.getAllByRole(role);
      expect(all.length, role).toBeGreaterThan(0);
      for (const el of all) expect(el, role).toHaveAccessibleName();
    }
    const ids = [...container.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("trae los menús también adentro de una hoja", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Abrir una hoja" }));
    const sheet = screen.getByRole("dialog", { name: "Lo que flota, en una hoja" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Menú" }));
    expect(within(sheet).getByRole("menu")).toBeInTheDocument();
  });

  it("la página lo muestra con el diseño nuevo, y en producción no existe", async () => {
    const { default: TestDsPage } = await import("./page");
    const { unmount } = render(TestDsPage());
    expect(screen.getByRole("heading", { name: "El kit de Ynara" })).toBeInTheDocument();
    unmount();
    vi.stubEnv("NODE_ENV", "production");
    expect(() => TestDsPage()).toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});
