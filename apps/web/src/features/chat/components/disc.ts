/**
 * Botón redondo del composer (voz, enviar, detener): el disco visible mide
 * 32 px y el toque, 44 (un pseudo-elemento de 6 px por lado, que se mete en el
 * relleno de la caja). Así el disco queda a 8 px del borde y la caja puede ser
 * concéntrica con él. Apretado al instante; la vuelta, en 150 ms.
 */
export const DISC_BUTTON =
  "relative flex h-8 w-8 shrink-0 touch-manipulation items-center justify-center rounded-full before:absolute before:-inset-1.5 before:content-[''] transition-[background-color,color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] active:scale-[0.96] active:duration-[var(--duration-instant)]";
