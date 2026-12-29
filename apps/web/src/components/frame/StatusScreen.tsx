import type { ReactNode } from "react";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { cn } from "@/lib/cn";
import "./frame.css";

type Props = {
  title: string;
  /** Qué hacer ahora. Nunca el error crudo: puede traer datos de la persona. */
  children: ReactNode;
  actions: ReactNode;
  /** Es la página entera (sin marco alrededor): trae su `<main>` y ocupa el alto. */
  page?: boolean;
  /** Se anuncia al aparecer (algo falló), en vez de esperar a que lo lean. */
  alert?: boolean;
};

/** Una pantalla que no pudo mostrar lo suyo: qué pasó, qué hacer y una salida. */
export function StatusScreen({ title, children, actions, page = false, alert = false }: Props) {
  const Root = page ? "main" : "div";
  return (
    <Root className={cn("y-status", page && "is-page")}>
      <YnaraDiamond size={40} state="rest" />
      <div role={alert ? "alert" : undefined}>
        <h1 className="y-title">{title}</h1>
        <p className="y-status-text">{children}</p>
      </div>
      <div className="y-status-acts">{actions}</div>
    </Root>
  );
}
