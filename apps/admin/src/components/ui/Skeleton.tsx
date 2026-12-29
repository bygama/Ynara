import { cn } from "@/lib/cn";

/** Hueco de carga con la forma de lo que viene. El texto es para el lector de pantalla. */
export function Skeleton({ label, className }: { label: string; className?: string }) {
  return (
    <div
      role="status"
      className={cn(
        "anim-pulse-soft rounded-[var(--radius-lg)] bg-[var(--color-bg-soft)]",
        className,
      )}
    >
      <span className="sr-only">Cargando {label}…</span>
    </div>
  );
}
