import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import "./Tag.css";

/**
 * Una etiqueta de cartón colgada del hilo: el nudo, la vuelta que pasa por el agujero y el cartón,
 * con su canto y su sombra. Es la misma en el precio y en el final; el color del cartón, del hilo
 * y del fondo los pone quien la usa.
 */
export function Tag({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("tag-hang", className)}>
      <div className="tag">
        <i className="tag-shade" aria-hidden="true" />
        <i className="tag-hole" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}
