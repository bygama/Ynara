/** Lo que tarda la hoja en salir: hasta ahí, el resto de la pantalla no recibe el foco. */
const SHEET_EXIT_MS = 400;

/** Cuánto más se espera a la fila nueva, que puede tardar en dibujarse, y cada cuánto se mira. */
const ROW_WAIT_MS = 1000;
const ROW_CHECK_MS = 100;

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
  let left = ROW_WAIT_MS;
  const move = () => {
    if (document.activeElement !== document.body) return;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-reminder]")];
    const moved = rows.find((el) => el.dataset.reminder === row);
    if (row && !moved && left > 0) {
      left -= ROW_CHECK_MS;
      setTimeout(move, ROW_CHECK_MS);
      return;
    }
    const target = moved ?? NEXT.map((s) => document.querySelector<HTMLElement>(s)).find(Boolean);
    target?.focus({ preventScroll: true });
  };
  setTimeout(move, SHEET_EXIT_MS);
}
