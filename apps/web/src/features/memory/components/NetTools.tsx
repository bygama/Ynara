import type { MouseEvent, ReactNode } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { Tooltip } from "@/components/kit/Tooltip";

type Props = {
  /** En el tope de zoom no se acerca más; en el piso no se aleja más. */
  edge: "min" | "max" | null;
  /** La red ya está encuadrada y ordenada: «Encuadrar» no tiene qué hacer. */
  home: boolean;
  /** `animate`: el click fue con el puntero (lo que se dispara con el teclado no se anima). */
  onZoomIn: (animate: boolean) => void;
  onZoomOut: (animate: boolean) => void;
  onHome: (animate: boolean) => void;
  /** El buscador de la red, a la izquierda de los controles (la misma pastilla). */
  search?: ReactNode;
};

/** Un click de teclado (Enter o Espacio sobre el botón) llega con `detail` 0. */
const byPointer = (event: MouseEvent) => event.detail > 0;

/**
 * Íconos que el set del kit todavía no tiene («menos» y «encuadrar»), con su
 * misma grilla de 44 y su trazo de 1,5 px reales. Cuando entren a `KitIcon`,
 * esto se va.
 */
function ToolIcon({ d }: { d: string }) {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 44 44"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable={false}
    >
      <path vectorEffect="non-scaling-stroke" d={d} />
    </svg>
  );
}

/**
 * La barra de la red, sobre su esquina de abajo: el buscador (lo que no coincide
 * baja) y los tres controles de la vista: acercar, alejar y encuadrar todo (que
 * además devuelve a su lugar los puntos que moviste). En el tope no se
 * deshabilitan con `disabled`, que les sacaría el foco al llegar: se anuncian
 * con `aria-disabled` y no hacen nada.
 */
export function NetTools({ edge, home, onZoomIn, onZoomOut, onHome, search }: Props) {
  return (
    <div className="y-mem-tools">
      {search}
      {/* biome-ignore lint/a11y/useSemanticElements: tres botones de una barra chica; un <fieldset> pediría leyenda visible. */}
      <div className="y-mem-tool-set" role="group" aria-label="Vista de la red">
        <Tooltip text="Acercar">
          <button
            type="button"
            className="y-mem-tool"
            aria-label="Acercar"
            aria-disabled={edge === "max" ? true : undefined}
            onClick={edge === "max" ? undefined : (event) => onZoomIn(byPointer(event))}
          >
            <KitIcon name="nuevo" size={18} />
          </button>
        </Tooltip>
        <Tooltip text="Alejar">
          <button
            type="button"
            className="y-mem-tool"
            aria-label="Alejar"
            aria-disabled={edge === "min" ? true : undefined}
            onClick={edge === "min" ? undefined : (event) => onZoomOut(byPointer(event))}
          >
            <ToolIcon d="M11 22h22" />
          </button>
        </Tooltip>
        <Tooltip text="Encuadrar la red">
          <button
            type="button"
            className="y-mem-tool"
            aria-label="Encuadrar la red"
            aria-disabled={home ? true : undefined}
            onClick={home ? undefined : (event) => onHome(byPointer(event))}
          >
            <ToolIcon d="M8 17V8h9M27 8h9v9M36 27v9h-9M17 36H8v-9" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
