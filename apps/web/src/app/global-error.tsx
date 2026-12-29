"use client";

import { useEffect } from "react";
import { StatusScreen } from "@/components/frame/StatusScreen";
import { Button } from "@/components/kit/Button";
import { DEFAULT_THEME } from "@/lib/defaultTheme";
import { applyThemeClass, useThemeStore } from "@/stores/theme";
import { fontBody, fontDisplay } from "./fonts";
import "./globals.css";

/**
 * La app entera falló, hasta el layout raíz: esta pantalla lo reemplaza, así que trae su
 * propio `<html>` (siempre con el diseño nuevo) y no usa nada de `Providers`. «Volver a Hoy» recarga la página a
 * propósito (un `<a>`, sin el router, que también puede estar roto).
 */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  useEffect(() => applyThemeClass(useThemeStore.getState()), []);

  return (
    <html
      lang="es-AR"
      data-theme={DEFAULT_THEME}
      data-ui="v2"
      className={`${fontDisplay.variable} ${fontBody.variable} text-size-md${DEFAULT_THEME === "dark" ? " theme-dark" : ""}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased">
        <title>Algo falló — Ynara</title>
        <div className="y-kit-root">
          <StatusScreen
            page
            alert
            title="No pude abrir Ynara"
            actions={
              <>
                <Button variant="primary" onClick={reset}>
                  Reintentar
                </Button>
                <a href="/hoy" className="y-btn y-btn-ghost">
                  Volver a Hoy
                </a>
              </>
            }
          >
            Probá de nuevo. Si sigue igual, cerrá la app y volvé a abrirla en un rato.
          </StatusScreen>
        </div>
      </body>
    </html>
  );
}
