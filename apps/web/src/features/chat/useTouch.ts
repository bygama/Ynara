import { useMediaQuery } from "@/hooks/useMediaQuery";

/** Un dispositivo que se usa con el dedo: el teclado es el de la pantalla. */
export const TOUCH = "(hover: none) and (pointer: coarse)";

/**
 * Si se escribe con el teclado de la pantalla. Ahí no hay Shift+Enter: Enter baja de
 * renglón y el mensaje sale con el botón.
 */
export function useTouch(): boolean {
  return useMediaQuery(TOUCH);
}
