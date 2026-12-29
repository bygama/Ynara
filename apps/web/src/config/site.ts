export const siteConfig = {
  name: "Ynara",
  description: "Asistente personal adaptativo con memoria propia.",
  // Donde vive la web hoy (docs/operations/DEPLOY.md). La vista previa de los enlaces
  // arma con esto la dirección de su imagen: si cambia el dominio, cambia acá.
  url: "https://yanarapp.mateogs.tech",
  // TODO: confirmar dominio definitivo y completar canales/social.
  links: {
    docs: "/docs",
  },
} as const;

export type SiteConfig = typeof siteConfig;
