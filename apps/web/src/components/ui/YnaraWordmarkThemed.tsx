import { cn } from "@/lib/cn";
import { YnaraWordmark } from "./YnaraWordmark";

type Props = {
  height?: number;
  className?: string;
};

/**
 * Lockup que elige su versión según el fondo (DESIGN.md §11.1), con la misma
 * lógica que `YnaraMarkThemed`: a color sobre Marfil y `mono-light` en Noche.
 *
 * Dibuja los dos y la hoja de estilos muestra uno, mirando la clase del tema en
 * `<html>`: el logo correcto está desde el primer pintado y lo que arma el
 * servidor coincide con lo que arma el navegador.
 */
export function YnaraWordmarkThemed({ height, className }: Props) {
  return (
    <>
      <YnaraWordmark
        height={height}
        variant="color"
        className={cn("block [html.theme-dark_&]:hidden", className)}
      />
      <YnaraWordmark
        height={height}
        variant="mono-light"
        className={cn("hidden [html.theme-dark_&]:block", className)}
      />
    </>
  );
}
