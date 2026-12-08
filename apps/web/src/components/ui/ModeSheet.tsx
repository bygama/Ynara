"use client";

import { isAgentMode } from "@ynara/core/features/chat";
import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import { Diamond } from "@/components/ui/Diamond";
import { AUTO_MODE_LABEL, MODES } from "@/components/ui/modes";
import { Sheet } from "@/components/ui/Sheet";
import { useAutoModeEnabled } from "@/features/chat/autoMode";
import { cn } from "@/lib/cn";
import { useActiveModeStore } from "@/stores/mode";

type Props = {
  open: boolean;
  onClose: () => void;
  /**
   * Modo marcado como actual (el activo global, o el de la sesión en el chat).
   * `"auto"` marca «Automático».
   */
  current: ChatRequestMode;
  /**
   * Side-effect opcional al elegir un modo, además de fijar el modo global.
   * Lo usa el chat para arrancar una conversación nueva en el modo elegido o,
   * con «Automático» prendido, para cambiar el modo de los próximos mensajes.
   */
  onAfterPick?: (mode: ChatRequestMode) => void;
  /**
   * Aviso opcional sobre la consecuencia de elegir un modo, mostrado arriba de
   * la lista. Lo usa el chat para avisar que cambiar de modo arranca una
   * conversación nueva (sienta la expectativa antes de elegir, no después).
   */
  note?: string;
  /**
   * La hoja cambia solo la conversación abierta (`onAfterPick`): no toca el
   * modo global ni con qué arrancan las conversaciones nuevas.
   */
  conversationOnly?: boolean;
};

/**
 * Picker de modo **único y compartido** (paridad con el mockup: el chip de Hoy,
 * el header del chat y el sidebar abren el mismo sheet). Elegir un modo fija el
 * **modo activo global** (`useActiveModeStore`), que re-tiñe toda la app vía
 * `useActiveMode` → `LivingField`/orbe/acentos. No crea sesiones por sí solo:
 * ese comportamiento extra lo inyecta el caller con `onAfterPick`.
 *
 * Si el backend ofrece «Automático» (ADR-035), va primero: Ynara elige el modo
 * con cada mensaje. Elegirlo deja el modo activo como estaba (sigue tiñendo la
 * app) y hace que las conversaciones nuevas arranquen en «Automático».
 */
export function ModeSheet({
  open,
  onClose,
  current,
  onAfterPick,
  note,
  conversationOnly = false,
}: Props) {
  const setMode = useActiveModeStore((s) => s.setMode);
  const setAuto = useActiveModeStore((s) => s.setAuto);
  const autoEnabled = useAutoModeEnabled();

  const pick = (mode: ChatRequestMode) => {
    if (!conversationOnly) {
      if (mode === AUTO_MODE) setAuto();
      else setMode(mode);
    }
    onAfterPick?.(mode);
    onClose();
  };

  const autoOn = current === AUTO_MODE;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Elegí cómo te acompaño"
      description="Ynara ajusta el tono, el foco y qué recuerda en cada modo."
    >
      {note ? (
        <p className="text-body-sm mb-2 rounded-[var(--radius-md)] bg-[var(--color-bg-soft)] px-3 py-2 text-[var(--color-ink-soft)]">
          {note}
        </p>
      ) : null}
      <ul className="flex flex-col">
        {autoEnabled ? (
          <li>
            <button
              type="button"
              onClick={() => pick(AUTO_MODE)}
              aria-current={autoOn ? "true" : undefined}
              className="flex w-full items-center gap-3.5 py-3.5 text-left transition-colors duration-[var(--duration-fast)]"
            >
              {/* Nodo hueco: el modo no está fijo, lo elige Ynara. */}
              <span
                aria-hidden
                className="h-2.5 w-2.5 shrink-0 rounded-[var(--radius-pill)] border border-[var(--color-ink)]"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="text-body font-semibold text-[var(--color-ink)]">
                    {AUTO_MODE_LABEL}
                  </span>
                  {/* Puede caer en un modo agente (Productividad, Memoria). */}
                  <span className="text-caption shrink-0 rounded-[var(--radius-pill)] bg-[var(--color-bg-soft)] px-2 py-0.5 text-[var(--color-ink-soft)]">
                    A veces actúa por vos
                  </span>
                </span>
                <span className="text-body-sm text-[var(--color-ink-soft)]">
                  Según cada mensaje.
                </span>
              </span>
              {autoOn ? <Diamond size={12} color="var(--color-ink-soft)" className="mr-1" /> : null}
            </button>
          </li>
        ) : null}
        {MODES.map((mode, i) => {
          const on = mode.id === current;
          return (
            <li key={mode.id}>
              <button
                type="button"
                onClick={() => pick(mode.id)}
                aria-current={on ? "true" : undefined}
                className={cn(
                  "flex w-full items-center gap-3.5 py-3.5 text-left transition-colors duration-[var(--duration-fast)]",
                  (i > 0 || autoEnabled) && "border-t border-[var(--color-border)]",
                )}
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-[var(--radius-pill)]"
                  style={{ backgroundColor: mode.tintVar }}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-center gap-2">
                    <span className="text-body font-semibold text-[var(--color-ink)]">
                      {mode.label}
                    </span>
                    {/* Micro-indicador de capacidad (derivado del routing real,
                        isAgentMode de @ynara/core): los modos agente actúan por
                        vos (ejecutan tools, escriben memoria); el resto solo
                        conversa. "Actúa por vos" en vez de "agenda" porque
                        Memoria es agente pero no toca el calendario. */}
                    <span className="text-caption shrink-0 rounded-[var(--radius-pill)] bg-[var(--color-bg-soft)] px-2 py-0.5 text-[var(--color-ink-soft)]">
                      {isAgentMode(mode.id) ? "Actúa por vos" : "Solo conversa"}
                    </span>
                  </span>
                  <span className="text-body-sm text-[var(--color-ink-soft)]">{mode.blurb}</span>
                </span>
                {on ? <Diamond size={12} color={mode.tintVar} className="mr-1" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
