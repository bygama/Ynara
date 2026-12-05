import type { MetadataRoute } from "next";
import { siteConfig } from "@/config/site";

/**
 * Lo que el navegador necesita para ofrecer «Instalar» y abrir la web como una app:
 * el nombre, los íconos y cómo se abre. Next lo sirve en `/manifest.webmanifest` y
 * agrega solo su `<link rel="manifest">`.
 *
 * `standalone` es lo que la abre en su propia ventana, sin la barra del navegador.
 * No hay service worker: para instalar no hace falta, y sin conexión Ynara no tiene
 * qué mostrar (todo sale del backend).
 *
 * Los íconos salen del ícono oficial de la app (`apps/mobile/assets/app-icon.png`).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: siteConfig.name,
    short_name: siteConfig.name,
    description: siteConfig.description,
    lang: "es-AR",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // El fondo mientras la app abre y el color de la barra de arriba.
    background_color: siteConfig.themeColor,
    theme_color: siteConfig.themeColor,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      // Android recorta este con la forma de cada teléfono (círculo, cuadrado
      // redondeado): por eso lleva el fondo completo y el isotipo más chico.
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
