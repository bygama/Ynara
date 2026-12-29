import { type RefObject, useCallback, useEffect, useRef } from "react";

/**
 * Devuelve el foco al volver de un estado que reemplazó lo que lo tenía (editar dentro de
 * una hoja). La ref va en el botón que lo recibe; `arm()` se llama al volver, y el foco va
 * en cuanto ese botón está de nuevo en pantalla.
 */
export function useReturnFocus<T extends HTMLElement>(): [RefObject<T | null>, () => void] {
  const ref = useRef<T>(null);
  const armed = useRef(false);
  useEffect(() => {
    if (!armed.current || !ref.current) return;
    armed.current = false;
    ref.current.focus();
  });
  const arm = useCallback(() => {
    armed.current = true;
  }, []);
  return [ref, arm];
}
