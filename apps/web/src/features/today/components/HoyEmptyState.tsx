"use client";

import { Button } from "@/components/ui/Button";
import { useStartChat } from "@/features/chat/useStartChat";
import { useActiveMode } from "@/hooks/useActiveMode";

/**
 * Estado vacío completo de Hoy (wireframe 07 / build-plan E5): cuando no hay
 * prioridades, en vez de un hint compacto se muestra una composición editorial
 * — un respiro de copy y el siguiente paso natural: hablar con Ynara. Sin
 * orbe: el diamante de la pantalla ya está en la cabecera, con su halo.
 * Reemplaza el `EmptyStateCard` chico de `PrioritiesSection`.
 *
 * El CTA abre una conversación nueva en el modo activo (no la lista de /chat,
 * que en escritorio no tiene cómo empezar una).
 */
export function HoyEmptyState() {
  const startChat = useStartChat();
  const activeMode = useActiveMode();

  return (
    <section className="flex flex-col items-center gap-4 rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-6 py-10 elev-2 text-center">
      <div className="flex flex-col gap-1">
        <h2 className="text-body font-semibold text-[var(--color-ink-deep)]">
          Tu día está despejado
        </h2>
        <p className="max-w-[44ch] text-pretty text-body text-[var(--color-ink-soft)]">
          Nada urgente por ahora. Aprovechá el respiro, o arrancá algo con Ynara.
        </p>
      </div>
      <Button onClick={() => startChat(activeMode)}>Hablar con Ynara</Button>
    </section>
  );
}
