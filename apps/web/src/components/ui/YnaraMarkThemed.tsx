import { cn } from "@/lib/cn";
import { YnaraMark } from "./YnaraMark";

type Props = {
  size?: number;
  className?: string;
  title?: string;
};

/**
 * Isotipo que elige su versión según el fondo (DESIGN.md §11.1): a color sobre
 * marfil y `mono-light` en Noche, donde el de color se pierde.
 *
 * Dibuja las dos y la hoja de estilos muestra una sola, mirando la clase del
 * tema en `<html>`. Así no hace falta leer el tema guardado desde JavaScript: el
 * logo correcto está desde el primer pintado, y lo que arma el servidor coincide
 * con lo que arma el navegador aunque la persona haya elegido el tema claro.
 */
export function YnaraMarkThemed({ size, className, title }: Props) {
  return (
    <>
      <YnaraMark
        size={size}
        title={title}
        variant="color"
        className={cn("[html.theme-dark_&]:hidden", className)}
      />
      <YnaraMark
        size={size}
        title={title}
        variant="mono-light"
        className={cn("hidden [html.theme-dark_&]:block", className)}
      />
    </>
  );
}
