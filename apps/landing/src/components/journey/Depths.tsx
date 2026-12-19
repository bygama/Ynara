import type { ReactNode } from "react";
import "./stage.css";
import "./Depths.css";

/**
 * Del agua para abajo: la noche de la marca, con sus ondas. Quedan quietas en la ventana mientras
 * pasa por encima todo lo demás, así no hay cortes entre una parte y la que sigue.
 */
export function Depths({ children }: { children: ReactNode }) {
  return (
    <div className="depths">
      <div className="depths-waves" aria-hidden="true">
        <div className="depths-pane">
          <i />
          <i />
        </div>
      </div>
      {children}
    </div>
  );
}
