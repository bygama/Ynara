import type { ReactNode } from "react";
import "./Paper.css";

/**
 * Un papel apoyado en la mesa. La capa de afuera hace la sombra y la de adentro gira
 * (`--r`): con la sombra aparte, la luz cae para el mismo lado en todos.
 */
export function Paper({ children }: { children: ReactNode }) {
  return (
    <div className="paper-shadow">
      <div className="paper-turn">{children}</div>
    </div>
  );
}
