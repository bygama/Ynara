import { afterEach, describe, expect, it } from "vitest";
import {
  buildThemeColorScript,
  buildThemeInitScript,
  modeInitScript,
  themeInitScript,
} from "./a11y-init";

/** Corre el pre-paint como lo corre el navegador (sin React). */
function runScript(script: string) {
  new Function(script)();
}

afterEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("theme-dark");
  document.documentElement.removeAttribute("data-theme");
});

describe("pre-paint del tema", () => {
  it("sin preferencia guardada aplica el tema por defecto que recibe", () => {
    runScript(buildThemeInitScript("light"));
    expect(document.documentElement.classList.contains("theme-dark")).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("light");

    runScript(buildThemeInitScript("dark"));
    expect(document.documentElement.classList.contains("theme-dark")).toBe(true);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("la preferencia guardada gana sobre el tema por defecto", () => {
    localStorage.setItem("ynara.theme", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
    runScript(buildThemeInitScript("light"));
    expect(document.documentElement.classList.contains("theme-dark")).toBe(true);
  });

  it("el script de siempre sigue con Noche por defecto", () => {
    expect(themeInitScript).toBe(buildThemeInitScript("dark"));
  });
});

describe("pre-paint del color de la barra del navegador", () => {
  const colors = { light: "#faf9f5", dark: "#242c3f" };
  const metas = () => document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  afterEach(() => {
    for (const meta of metas()) meta.remove();
  });

  it("sigue el tema elegido por la persona, no el de fábrica", () => {
    localStorage.setItem("ynara.theme", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
    runScript(buildThemeInitScript("light") + buildThemeColorScript(colors));
    expect(metas()).toHaveLength(1);
    expect(metas()[0]?.content).toBe(colors.dark);
  });

  it("sin elección guardada, el del tema por defecto", () => {
    runScript(buildThemeInitScript("light") + buildThemeColorScript(colors));
    expect(metas()[0]?.content).toBe(colors.light);
  });
});

describe("pre-paint del modo (diseño nuevo)", () => {
  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    document.documentElement.removeAttribute("data-mode");
  });

  it("el modo elegido va a <html data-mode> antes del primer paint", () => {
    localStorage.setItem(
      "ynara.active-mode",
      JSON.stringify({ state: { mode: "bienestar", auto: false }, version: 0 }),
    );
    runScript(modeInitScript);
    expect(document.documentElement.dataset.mode).toBe("bienestar");
  });

  it("sin modo elegido toma el primer modo de interés del onboarding", () => {
    sessionStorage.setItem(
      "ynara.user",
      JSON.stringify({ state: { interestedModes: ["nada", "estudio"] }, version: 0 }),
    );
    runScript(modeInitScript);
    expect(document.documentElement.dataset.mode).toBe("estudio");
  });

  it("lee la sesión de localStorage, donde vive desde que persiste en la app instalada", () => {
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({ state: { interestedModes: ["vida"] }, version: 0 }),
    );
    runScript(modeInitScript);
    expect(document.documentElement.dataset.mode).toBe("vida");
  });

  it("sin nada guardado (o con basura) no pone el atributo", () => {
    localStorage.setItem("ynara.active-mode", "{no es json");
    runScript(modeInitScript);
    expect(document.documentElement.hasAttribute("data-mode")).toBe(false);
  });
});
