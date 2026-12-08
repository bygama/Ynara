"use client";

import type { ModeId } from "@/components/ui/modes";
import { YnaraOrb } from "@/components/ui/YnaraOrb";

/**
 * Header de la conversación: la **presencia de Ynara** (orbe teñido por el
 * modo, y «Ynara» en el celular). Sin flecha de volver: en escritorio la barra
 * lateral y en el celular la barra inferior (Chat, Hoy) ya llevan a donde
 * volvería. El modo no se elige acá: vive en la fila de herramientas del campo
 * de escritura (`ChatModeButton`), donde se escribe.
 *
 * `busy` pausa el latido del orbe mientras Ynara responde: el turno tiene su
 * propia línea de estado con su diamante, y solo una cosa se mueve.
 */
export function ChatHeader({ mode, busy = false }: { mode: ModeId; busy?: boolean }) {
  return (
    // Sin filete: la cabecera se separa del hilo con aire. A todo el ancho, con
    // el contenido en la columna del chat (`--col-chat`).
    <header className="shrink-0 px-4 py-2">
      <div className="mx-auto flex min-h-11 w-full max-w-[var(--col-chat)] items-center gap-2">
        <YnaraOrb size={34} modeId={mode} paused={busy} glow="halo" />
        {/* En escritorio el nombre ya está en la barra lateral. */}
        <span
          className="text-body font-semibold text-[var(--color-ink)] lg:hidden"
          style={{ fontFamily: "var(--font-display), 'Space Grotesk', system-ui, sans-serif" }}
        >
          Ynara
        </span>
      </div>
    </header>
  );
}
