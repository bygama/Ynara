"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

type Variant = "info" | "success" | "error";

type Props = {
  /** Texto, o un fragmento si parte del texto se recorta (el lector lo oye entero). */
  message: ReactNode;
  visible: boolean;
  onDismiss: () => void;
  variant?: Variant;
  /** ms — 0 desactiva el auto-dismiss. */
  duration?: number;
  className?: string;
  /**
   * Una acción dentro del aviso («Deshacer», skill ynara-interfaz §3). Su
   * botón lleva `data-toast-action`, para que quien lo muestra le pase el foco.
   */
  action?: { label: string; onClick: () => void };
};

/** El atributo del botón de la acción del aviso. */
export const TOAST_ACTION_ATTRIBUTE = "data-toast-action";

const VARIANTS: Record<Variant, string> = {
  info: "bg-[var(--color-ink)] text-[var(--color-on-ink)]",
  // Azul plano de marca: el gradiente como fill de superficie es anti-patrón (§3.4).
  success: "bg-[var(--color-blue-flat)] text-[var(--color-on-dark)]",
  error: "bg-[var(--color-error)] text-[var(--color-on-error)]",
};

/** Duración de la animación de salida (§8.2: 200ms out). Espeja --duration-base. */
const EXIT_MS = 200;

export function Toast({
  message,
  visible,
  onDismiss,
  variant = "info",
  duration = 3000,
  className,
  action,
}: Props) {
  // `leaving` es el único estado pintado: marca que corre la animación de salida.
  // `rendered` NO se copia a estado; se deriva en render como `visible || leaving`
  // así el toast sigue montado mientras anima la salida (200ms) y se desmonta
  // solo cuando `leaving` vuelve a false. Derivar evita la copia stale del prop.
  const [leaving, setLeaving] = useState(false);
  const rendered = visible || leaving;
  // El "previo de visible" sólo sirve para detectar el cambio del prop EN RENDER
  // (patrón recomendado de React para "ajustar estado al cambiar un prop");
  // nunca se pinta, así que va en un ref para no forzar un render extra.
  const prevVisibleRef = useRef(visible);
  if (visible !== prevVisibleRef.current) {
    const wasRendered = prevVisibleRef.current || leaving;
    prevVisibleRef.current = visible;
    if (visible) {
      // Entrada: cancelar cualquier salida en curso (rendered ya es true por `visible`).
      setLeaving(false);
    } else if (wasRendered) {
      // Salida: arranca la animación out; el desmontaje lo demora el timer.
      setLeaving(true);
    }
  }

  // Ref para que el auto-dismiss no dependa de la identidad de `onDismiss`: los
  // callers pasan arrows inline, y tenerlo en deps reiniciaría el timer en cada
  // render del padre (el toast viviría más de `duration`).
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!visible || duration <= 0) return;
    const id = window.setTimeout(() => onDismissRef.current(), duration);
    return () => window.clearTimeout(id);
  }, [visible, duration]);

  // Único efecto real: el timer que termina la salida tras EXIT_MS. Al apagar
  // `leaving`, `rendered` (= visible || leaving) cae a false y el toast se
  // desmonta. Si `visible` vuelve a true durante la salida, el ajuste-en-render
  // pone leaving=false y el cleanup limpia este timeout.
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setLeaving(false), EXIT_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);

  if (!rendered) return null;

  /*
   * variant=error usa role=alert + aria-live=assertive para interrumpir
   * inmediato (importante para feedback de error post-submit). Las otras
   * usan role=status + aria-live=polite para no cortar la lectura del SR.
   */
  const isError = variant === "error";

  return (
    // Wrapper de posición: el centrado (translateX -50%) vive acá para no
    // chocar con el transform (translateY) de las animaciones de la caja.
    // En teléfono queda arriba de la barra de abajo (56 px + borde + área segura),
    // igual que el botón de Agenda; desde `lg` la barra pasa a ser la lateral.
    // `w-max` evita que el `left-1/2` lo encoja a medio viewport y parta el texto.
    <div className="fixed bottom-[calc(4.5rem_+_env(safe-area-inset-bottom))] left-1/2 z-50 w-max max-w-[calc(100vw_-_2rem)] -translate-x-1/2 lg:bottom-6">
      <div
        role={isError ? "alert" : "status"}
        aria-live={isError ? "assertive" : "polite"}
        // Leer el aviso entero cuando cambia una parte (otro título en «Borraste «…».»).
        aria-atomic="true"
        className={cn(
          "rounded-[var(--radius-md)] px-5 py-3 shadow-lifted",
          leaving ? "anim-toast-out" : "anim-toast-in",
          VARIANTS[variant],
          action && "flex items-center gap-4 py-0 pr-2",
          className,
        )}
      >
        {/* Con acción, una línea: el texto se encoge (un `truncate` adentro recorta con «…») y
            la acción no. */}
        <p className={cn("text-body", action && "flex min-w-0 whitespace-nowrap py-3")}>
          {message}
        </p>
        {action ? (
          <button
            type="button"
            {...{ [TOAST_ACTION_ATTRIBUTE]: "" }}
            // Mientras sale, la acción ya no vale (el borrado salió). `aria-disabled`
            // y no `disabled`/`inert`: así no pierde el foco a mitad de la salida
            // y quien muestra el aviso todavía puede pasarlo a otro lado.
            aria-disabled={leaving || undefined}
            onClick={leaving ? undefined : action.onClick}
            className="min-h-11 shrink-0 touch-manipulation rounded-[var(--radius-sm)] px-3 text-button underline underline-offset-4 transition-[scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] active:scale-[0.96]"
          >
            {action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}
