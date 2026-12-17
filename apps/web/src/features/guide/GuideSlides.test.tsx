import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useA11yStore } from "@/stores/a11y";
import { GUIDE_SLIDES } from "./copy";
import { GuideSlides } from "./GuideSlides";

const TITLES = GUIDE_SLIDES.map((s) => s.title);

/** El título de la pantalla que se ve (las otras están `inert` y ocultas). */
function activeTitle(): string | null {
  return screen.getByRole("tabpanel").querySelector("h1, h3")?.textContent ?? null;
}

function renderPage(props: Partial<Parameters<typeof GuideSlides>[0]> = {}) {
  const onFinish = vi.fn();
  const onSkip = vi.fn();
  render(
    <GuideSlides
      variant="page"
      finishLabel="Empezar"
      onFinish={onFinish}
      onSkip={onSkip}
      {...props}
    />,
  );
  return { onFinish, onSkip };
}

beforeEach(() => {
  useA11yStore.getState().reset();
});

describe("GuideSlides", () => {
  it("arranca en la primera, con el título enfocado y su ejemplo", () => {
    renderPage();
    const heading = screen.getByRole("heading", { level: 1, name: TITLES[0] });
    expect(heading).toHaveFocus();
    // El ejemplo, para el lector en el texto; la miniatura es una ilustración (oculta).
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("Por ejemplo: «Recordame llamar a mamá mañana a las 18.»");
    expect(document.querySelector(".y-guide-stages")).toHaveAttribute("aria-hidden", "true");
    expect(document.querySelector(".y-guide-stage.is-active .y-guide-said")).toHaveTextContent(
      "Recordame llamar a mamá",
    );
    // Una sola pantalla para la accesibilidad: las otras quedan fuera.
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });

  it("«Siguiente» recorre las cuatro y en la última dice «Empezar» y termina", async () => {
    const { onFinish, onSkip } = renderPage();
    const action = screen.getByRole("button", { name: "Siguiente" });
    for (const title of TITLES.slice(1)) {
      await userEvent.click(action);
      expect(activeTitle()).toBe(title);
    }
    // El mismo botón (el foco no se pierde), con el rótulo del final.
    expect(action).toHaveTextContent("Empezar");
    expect(onFinish).not.toHaveBeenCalled();
    await userEvent.click(action);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("«Saltar» está en todas y salta", async () => {
    const { onSkip, onFinish } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await userEvent.click(screen.getByRole("button", { name: "Saltar" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it("las flechas se mueven sin pasarse y Escape salta", () => {
    const { onSkip } = renderPage();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(activeTitle()).toBe(TITLES[0]);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(activeTitle()).toBe(TITLES[2]);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(activeTitle()).toBe(TITLES[1]);
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(activeTitle()).toBe(TITLES[3]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("con teclado no anima; con el puntero sí", async () => {
    renderPage();
    const guide = screen.getByRole("region", { name: "Cómo usar Ynara" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(guide).toHaveClass("is-instant");
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(guide).not.toHaveClass("is-instant");
  });

  it("con menos movimiento, nunca anima", async () => {
    useA11yStore.getState().setMotion("reduce");
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(screen.getByRole("region", { name: "Cómo usar Ynara" })).toHaveClass("is-instant");
  });

  it("las rayitas son una sola parada de Tab y marcan dónde está", async () => {
    renderPage();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(TITLES);
    expect(tabs.filter((t) => t.tabIndex === 0)).toHaveLength(1);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    // Tocar una lleva a esa pantalla.
    await userEvent.click(tabs[2] as HTMLElement);
    expect(activeTitle()).toBe(TITLES[2]);
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");

    // Con el foco en las rayitas, las flechas lo llevan con la pantalla; Inicio y Fin, a
    // las puntas.
    (tabs[2] as HTMLElement).focus();
    fireEvent.keyDown(tabs[2] as HTMLElement, { key: "ArrowLeft" });
    expect(tabs[1]).toHaveFocus();
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: "End" });
    expect(tabs[3]).toHaveFocus();
    expect(activeTitle()).toBe(TITLES[3]);
    fireEvent.keyDown(tabs[3] as HTMLElement, { key: "Home" });
    expect(tabs[0]).toHaveFocus();
  });

  it("la miniatura y el texto cambian juntos; las tarjetas de ejemplos son texto", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    const stages = document.querySelectorAll(".y-guide-stage");
    expect(stages[1]).toHaveClass("is-active");
    expect(stages[0]).not.toHaveClass("is-active");
    const more = screen.getByRole("list", { name: "Más para decirme" });
    expect(more).toHaveTextContent("Agendame el cumple de Juli el sábado.");
    expect(more.querySelector("button, a")).toBeNull();
  });

  it("anuncia la pantalla nueva al cambiar, no al entrar", async () => {
    renderPage();
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).toHaveTextContent("");
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(live).toHaveTextContent(TITLES[1] as string);
  });

  it("en una hoja: sin «Saltar», el título no roba el foco y Escape queda para la hoja", () => {
    const onFinish = vi.fn();
    render(<GuideSlides variant="sheet" finishLabel="Listo" onFinish={onFinish} />);
    expect(screen.queryByRole("button", { name: "Saltar" })).toBeNull();
    const heading = screen.getByRole("heading", { level: 3, name: TITLES[0] });
    expect(heading).not.toHaveFocus();
    // Las flechas valen aunque el foco esté en la cruz de la hoja (afuera de la guía).
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(activeTitle()).toBe(TITLES[1]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onFinish).not.toHaveBeenCalled();
    expect(activeTitle()).toBe(TITLES[1]);
  });

  it("desde las rayitas, el lector oye solo la bajada (el título es el nombre de la rayita)", () => {
    renderPage();
    const tabs = screen.getAllByRole("tab");
    (tabs[0] as HTMLElement).focus();
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: "ArrowRight" });
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).toHaveTextContent(GUIDE_SLIDES[1]?.sub as string);
    expect(live).not.toHaveTextContent(TITLES[1] as string);
    expect(screen.getByRole("tablist", { name: "Pantallas de la guía" })).toBeInTheDocument();
  });
});
