"use client";

import { Icon } from "@ynara/ui";
import { cn } from "@/lib/cn";

/**
 * Botón flotante "ir al final" del chat (§10 / PR #9). Aparece cuando la
 * persona subió de verdad (más de 160 px, `useChatAutoScroll`) y al tocarlo
 * vuelve al fondo. Redondo neutro 44×44 (tap target §12), callado (elevación
 * baja, tinta suave), chevron hacia abajo del set propio — sin glifo de flecha
 * literal (§9). Flota abajo-centro del área de mensajes, justo arriba del
 * composer.
 *
 * Entra y sale con un fundido de opacidad (una transición, así un cambio a
 * mitad de camino se retoma); la salida es más corta que la entrada. Oculto
 * queda montado pero inerte: no se toca ni se alcanza con el Tab. Con
 * movimiento reducido el fundido queda (200 ms, por la cascada de globals.css).
 *
 * El icono es decorativo (`aria-hidden` por default del `Icon`); el botón lleva
 * el `aria-label`.
 */
type Props = {
  /** Mostrar el botón. Si es false queda invisible e inerte. */
  visible: boolean;
  /** Volver al fondo de la conversación. */
  onClick: () => void;
  /** Ajustes de lugar (el diseño nuevo lo sube por encima del compositor flotante). */
  className?: string;
};

export function JumpToBottomButton({ visible, onClick, className }: Props) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Ir al final"
      aria-hidden={!visible || undefined}
      inert={!visible || undefined}
      tabIndex={visible ? undefined : -1}
      className={cn(
        "absolute bottom-4 left-1/2 z-10 -translate-x-1/2 touch-manipulation",
        "flex h-11 w-11 items-center justify-center rounded-[var(--radius-pill)]",
        "bg-[var(--color-bg)] text-[var(--color-ink-soft)] elev-1",
        "transition-[opacity,background-color,color] ease-[var(--ease-out-soft)]",
        // `hover:` ya va dentro de `@media (hover: hover)` en Tailwind v4.
        "hover:bg-[var(--color-bg-soft)] hover:text-[var(--color-ink)]",
        visible
          ? "opacity-100 duration-[var(--duration-fade)]"
          : "pointer-events-none opacity-0 duration-[var(--duration-fast)]",
        className,
      )}
    >
      <Icon name="chevron" size={20} />
    </button>
  );
}
