import { cn } from "@/lib/cn";
import "./Strand.css";

/**
 * Un tramo del hilo que no baja derecho: la línea y el rombo de la punta. La forma y hasta
 * dónde llega se las da quien lo mueve, con `createStrand`.
 */
export function Strand({ className }: { className?: string }) {
  return (
    <svg className={cn("strand", className)} aria-hidden="true">
      <path />
      <g>
        <circle />
        <rect transform="rotate(45)" />
      </g>
    </svg>
  );
}
