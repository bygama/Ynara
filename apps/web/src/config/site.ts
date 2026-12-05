export const siteConfig = {
  name: "Ynara",
  description: "Asistente personal adaptativo con memoria propia.",
  url: "https://ynara.app",
  // El lienzo de Noche, el tema con el que abre la web (`--color-bg-canvas` del bloque
  // oscuro de globals.css). El manifest y la etiqueta `theme-color` no leen variables
  // de CSS, por eso el valor va escrito acá; `manifest.test.ts` avisa si se desfasan.
  themeColor: "#242c3f",
  // TODO: confirmar dominio definitivo y completar canales/social.
  links: {
    docs: "/docs",
  },
} as const;

export type SiteConfig = typeof siteConfig;
