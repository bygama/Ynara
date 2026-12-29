import { FEATURES } from "@/lib/features";

/**
 * El lienzo de cada tema (`--bg` con el diseño nuevo, `--color-bg-canvas` en el de
 * siempre). La barra del navegador y el manifest no leen variables de CSS, por eso los
 * valores van escritos acá; `themeColor.test.ts` avisa si se desfasan de globals.css.
 */
export const THEME_COLORS: Record<"light" | "dark", string> = {
  light: FEATURES.newDesign ? "#faf9f5" : "#eeeae2",
  dark: "#242c3f",
};

/** Pinta la barra del navegador con el tema que tiene puesto el `<html>`. */
export function applyThemeColor(): void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = THEME_COLORS[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
}
