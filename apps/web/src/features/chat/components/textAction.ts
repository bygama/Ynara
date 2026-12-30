import { FEATURES } from "@/lib/features";

/**
 * Botón de texto callado de las acciones del turno («Copiar», «Repetir»,
 * «Seguir», «Editar»): tinta suave, sin fondo, la tinta plena al pasar. Se
 * ve de 32 px de alto en escritorio y toca 44 en móvil. En escritorio toca
 * 40: un pseudo-elemento se mete 4 px arriba y abajo, en el aire de la fila
 * (en móvil no tiene alto). Apretado al instante; la vuelta, en 150 ms.
 */
export const TEXT_ACTION =
  "relative inline-flex h-11 shrink-0 touch-manipulation items-center rounded-[var(--radius-pill)] px-2 text-body-sm text-[var(--color-ink-soft)] transition-[color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] before:absolute before:inset-x-0 before:content-[''] hover:text-[var(--color-ink)] active:scale-[0.96] active:duration-[var(--duration-instant)] disabled:cursor-not-allowed disabled:text-[var(--color-ink-faint)] [@media(pointer:fine)]:h-8 [@media(pointer:fine)]:before:-inset-y-1";

/**
 * Botón de texto de una fila sin alto propio (las acciones de la pregunta):
 * se ve de 24 px y toca 44 con el dedo o en una pantalla angosta, con un
 * pseudo-elemento que se mete en el aire de arriba y de abajo; en escritorio, 24.
 * (En el diseño anterior, 44 solo con el dedo.)
 */
export const TEXT_ACTION_COMPACT = `relative h-6 [@media(pointer:fine)]:h-6 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] ${FEATURES.newDesign ? "[@media(pointer:fine)]:before:-inset-y-2.5 [@media(pointer:fine)_and_(min-width:56.25rem)]:before:hidden" : "[@media(pointer:fine)]:before:hidden"}`;

/**
 * Lo que está callado en reposo: no se dibuja (`opacity`, nunca `display:
 * none`, así el Tab lo alcanza) ni recibe toques (un toque perdido no copia
 * ni edita), y aparece al pasar o al enfocar el turno. El foco con teclado lo
 * revela igual: `pointer-events` no le cambia nada al Tab.
 */
export const QUIET_UNTIL_TURN =
  "pointer-events-none opacity-0 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] group-focus-within/turn:pointer-events-auto group-focus-within/turn:opacity-100 group-hover/turn:pointer-events-auto group-hover/turn:opacity-100";

/** Lo callado que en pantallas táctiles (sin hover) se ve siempre. */
export const SHOWN_ON_TOUCH =
  "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

/**
 * Lo callado que en pantallas táctiles (sin hover) no tiene cómo aparecer: no
 * se dibuja ni guarda su ancho, así lo que sigue en la fila no queda corrido.
 * Sigue en el árbol de accesibilidad y en el orden del Tab (`sr-only`, no
 * `display: none`): un lector de pantalla o un teclado lo alcanzan, y con foco
 * de teclado vuelve a verse. Vale solo para un dato repetido que ya está a la
 * vista en otro turno.
 */
export const HIDDEN_ON_TOUCH =
  "[@media(hover:none)]:sr-only [@media(hover:none)]:focus-visible:not-sr-only";
