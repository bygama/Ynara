import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { siteConfig } from "@/config/site";
import { THEME_COLORS } from "@/config/themeColor";
import { DEFAULT_THEME } from "@/lib/defaultTheme";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import {
  a11yInitScript,
  buildThemeColorScript,
  buildThemeInitScript,
  modeInitScript,
} from "./a11y-init";
import { fontBody, fontDisplay } from "./fonts";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: {
    default: siteConfig.name,
    template: `%s — ${siteConfig.name}`,
  },
  description: siteConfig.description,
  // La vista previa al compartir un enlace. La imagen es `opengraph-image.png`, acá al lado.
  metadataBase: new URL(siteConfig.url),
  openGraph: {
    type: "website",
    siteName: siteConfig.name,
    title: siteConfig.name,
    description: siteConfig.description,
    locale: "es_AR",
  },
  twitter: { card: "summary_large_image" },
  applicationName: siteConfig.name,
  // El ícono de la pestaña y el que usa iPhone al agregar la web al inicio. Los de
  // la web instalada en Android y en la compu van en `manifest.ts`.
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  // iPhone: el nombre debajo del ícono y la barra de la hora, con el tema de fábrica (es
  // fija: no puede seguir el que elige cada persona). La web queda debajo, no por detrás.
  appleWebApp: {
    title: siteConfig.name,
    statusBarStyle: DEFAULT_THEME === "dark" ? "black" : "default",
  },
};

/**
 * El teclado del celular achica la página en vez de taparla: el campo del chat queda a la
 * vista. Next completa el ancho y la escala. Sin `themeColor`: lo pone el pre-paint de abajo.
 * El diseño de siempre queda como estaba: el color fijo de Noche y nada más.
 */
export const viewport: Viewport = FEATURES.newDesign
  ? { interactiveWidget: "resizes-content" }
  : { themeColor: THEME_COLORS.dark };

/**
 * El pre-paint de a11y y tema, con el tema por defecto del interruptor. El color de la
 * barra del navegador va acá y no en `viewport`: depende del tema que eligió la persona,
 * y el servidor no lo conoce.
 */
const prePaintScript =
  a11yInitScript +
  buildThemeInitScript(DEFAULT_THEME) +
  (FEATURES.newDesign ? buildThemeColorScript(THEME_COLORS) + modeInitScript : "");

/**
 * El origen de la API, para abrir la conexión (DNS, TCP y TLS) mientras baja el JS:
 * la API vive en otro dominio y el primer fetch ya no paga el saludo. `anonymous`
 * porque el cliente manda el token en un header, sin cookies: es la conexión que
 * después usa `fetch`.
 */
const apiOrigin = new URL(env.NEXT_PUBLIC_API_URL).origin;

export default function RootLayout({ children }: { children: ReactNode }) {
  const dark = DEFAULT_THEME === "dark";
  const fontClasses = `${fontDisplay.variable} ${fontBody.variable} text-size-md${dark ? " theme-dark" : ""}`;
  return (
    <html
      lang="es-AR"
      // Noche es el DEFAULT server-rendered (paridad con el mockup dark-first):
      // `data-theme="dark"` + `.theme-dark`. Si el usuario eligió claro, el
      // pre-paint de abajo le saca la clase + pone data-theme="light" ANTES del
      // primer paint (sin flash), y el ThemeApplier (providers.tsx) lo mantiene
      // en sync tras hidratar. `color-scheme` por tema vive en globals.css, así
      // el browser nunca aplica `prefers-color-scheme` por su cuenta.
      data-theme={DEFAULT_THEME}
      // Diseño nuevo (`FEATURES.newDesign`): `data-ui="v2"` prende sus tokens y su
      // marco (globals.css). Sin el interruptor el atributo no está y nada cambia.
      data-ui={FEATURES.newDesign ? "v2" : undefined}
      suppressHydrationWarning
      className={fontClasses}
    >
      <head>
        <link rel="preconnect" href={apiOrigin} crossOrigin="anonymous" />
        {/*
          Scripts inline pre-paint para aplicar preferencias persistidas
          (a11y + tema) antes del primer render. Evitan FOUC entre el
          default server-rendered (text-size-md, claro) y la preferencia
          del usuario. Sincronizados con stores/a11y.ts y stores/theme.ts.
        */}
        {/* Script crítico inline anti-FOUC: DEBE correr síncrono antes del primer paint. next/script (afterInteractive/lazyOnload) corre tras hidratar → reintroduce el flash de tema. */}
        {/* react-doctor/nextjs-no-native-script se apaga en doctor.config.js (no inline: chocaría con el biome-ignore de abajo, que debe quedar pegado al <script>). */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: snippet inline necesario para correr antes del primer paint y evitar FOUC; contenido es código propio en a11y-init.ts, no input del usuario. */}
        <script dangerouslySetInnerHTML={{ __html: prePaintScript }} />
      </head>
      <body className="min-h-screen antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
