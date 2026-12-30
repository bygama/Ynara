/** Lo que tarda la hoja en salir: hasta ahí, el resto de la pantalla no recibe el foco. */
const SHEET_EXIT_MS = 400;

/** Dónde sigue el teclado en cada vista: el hilo o, sin hilo, el día elegido. */
const NEXT = [
  ".y-agenda-hilo button",
  ".y-agenda-mo-day[tabindex='0']",
  ".y-agenda-wk-head[tabindex='0']",
  ".y-agenda-day[aria-pressed='true']",
];

/**
 * La fila que abrió la hoja se movió o se fue: el foco, si quedó suelto, va a la nueva
 * (`row`, un recordatorio) o a la primera del hilo.
 */
export function refocus(row?: string) {
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-reminder]")];
    const target =
      rows.find((el) => el.dataset.reminder === row) ??
      NEXT.map((s) => document.querySelector<HTMLElement>(s)).find(Boolean);
    target?.focus({ preventScroll: true });
  }, SHEET_EXIT_MS);
}
