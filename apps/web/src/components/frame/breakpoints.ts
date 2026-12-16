/**
 * Los cortes del marco del diseño nuevo (DESIGN.md v6 §7.1), para JS. En rem,
 * para que acompañen al zoom del navegador: 56.25rem = 900 px, 62.875rem =
 * 1006 px, 82.5rem = 1320 px y 40rem = 640 px a 16 px. En CSS son las mismas
 * cifras en kit.css y, en Tailwind, las variantes `frame:`, `duo:` y `side:`
 * (globals.css). Se usan con `useMediaQuery(BREAKPOINTS.framed)`.
 *
 *  - `framed` (≥ 900 px): marco con riel, muesca, campo global y rincón. Abajo,
 *    la estructura móvil (cabecera y barra inferior).
 *  - `duo` (≥ 1006 px): `.y-duo` pasa a dos columnas.
 *  - `side` (≥ 1320 px): la columna derecha con búsqueda, pila y abanico. Por
 *    debajo la pila y el abanico no existen: nada importante vive solo ahí.
 *  - `wide` (≥ 1600 px): escritorio amplio. La letra sube un punto y las columnas,
 *    la columna derecha y el campo se ensanchan (tokens en globals.css).
 *  - `narrowSheet` (≤ 640 px): las hojas suben desde abajo y se arrastran.
 */
export const BREAKPOINTS = {
  framed: "(min-width: 56.25rem)",
  duo: "(min-width: 62.875rem)",
  side: "(min-width: 82.5rem)",
  wide: "(min-width: 100rem)",
  narrowSheet: "(max-width: 40rem)",
} as const;
