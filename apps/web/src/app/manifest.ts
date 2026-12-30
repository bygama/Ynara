import type { MetadataRoute } from "next";
import { siteConfig } from "@/config/site";
import { THEME_COLORS } from "@/config/themeColor";
import { DEFAULT_THEME } from "@/lib/defaultTheme";
import { FEATURES } from "@/lib/features";

const shortcutIcons = [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }];

/**
 * Lo que el navegador necesita para ofrecer «Instalar» y abrir la web como una app:
 * el nombre, los íconos y cómo se abre. Next lo sirve en `/manifest.webmanifest` y
 * agrega solo su `<link rel="manifest">`.
 *
 * `standalone` es lo que la abre en su propia ventana, sin la barra del navegador.
 * Sin conexión, `sw.js` muestra `offline.html`: todo lo demás sale del backend.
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
    // El fondo mientras la app abre y la barra de arriba, con el tema de fábrica: el
    // manifest es uno solo para todos. Ya abierta, manda el tema que eligió la persona.
    background_color: THEME_COLORS[DEFAULT_THEME],
    theme_color: THEME_COLORS[DEFAULT_THEME],
    // Al mantener apretado el ícono (Android y la compu; iPhone no los muestra). Vienen con el
    // diseño nuevo.
    ...(FEATURES.newDesign
      ? {
          shortcuts: [
            { name: "Hablar", url: "/hablar", icons: shortcutIcons },
            { name: "Hoy", url: "/hoy", icons: shortcutIcons },
            { name: "Nuevo recordatorio", url: "/recordar", icons: shortcutIcons },
          ],
        }
      : {}),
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
