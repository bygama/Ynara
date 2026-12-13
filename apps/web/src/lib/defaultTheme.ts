import { FEATURES } from "./features";

/**
 * Tema sin elección guardada: Noche en la app de siempre (paridad con el mockup
 * canónico, que es dark-first) y Marfil con el diseño nuevo (plan del 12/12). Lo
 * usan el store de tema, el pre-paint (`app/a11y-init.ts`) y el `<html>` de
 * `app/layout.tsx`. Vive aparte del store para que el layout (server) no cargue
 * zustand.
 */
export const DEFAULT_THEME: "light" | "dark" = FEATURES.newDesign ? "light" : "dark";
