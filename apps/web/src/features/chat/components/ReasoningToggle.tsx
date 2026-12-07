"use client";

import { useShowReasoningStore } from "@/stores/showReasoning";

/**
 * Switch accesible "Ver razonamiento" (display-only). Prende/apaga el colapsable
 * "Pensando…" de las respuestas; NO manda nada al backend ni cambia el thinking
 * del modelo. Vive en la fila de herramientas del composer del chat.
 *
 * a11y: `role="switch"` + `aria-checked` ligado al store. El track/thumb es
 * decorativo (`aria-hidden`); el estado lo comunica el role + el label visible.
 */
export function ReasoningToggle() {
  const enabled = useShowReasoningStore((s) => s.enabled);
  const toggle = useShowReasoningStore((s) => s.toggle);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={toggle}
      data-testid="toggle-reasoning"
      // 32 px a la vista (la fila de la caja) y 44 de toque: el
      // pseudo-elemento se mete 6 px arriba y abajo en el relleno.
      className="relative inline-flex h-8 min-w-0 touch-manipulation items-center gap-2 rounded-[var(--radius-pill)] px-2 text-body-sm text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:text-[var(--color-ink)]"
    >
      <span
        aria-hidden
        className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-[var(--radius-pill)] transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none"
        style={{
          backgroundColor: enabled ? "var(--color-ink)" : "var(--color-border-strong)",
        }}
      >
        <span
          className="absolute h-3 w-3 rounded-[var(--radius-pill)] bg-[var(--color-bg)] transition-transform duration-[var(--duration-fast)] motion-reduce:transition-none"
          style={{ transform: enabled ? "translateX(13px)" : "translateX(3px)" }}
        />
      </span>
      <span className="truncate">Ver razonamiento</span>
    </button>
  );
}
