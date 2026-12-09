"use client";

import { Icon } from "@ynara/ui";
import { useState } from "react";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { AUTO_MODE_LABEL, MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import { useNewChatMode } from "@/features/chat/autoMode";
import { cn } from "@/lib/cn";
import { formatHoyDate, greet } from "../format";

type Props = {
  displayName: string;
  activeMode: ModeId;
  /** Referencia temporal (inyectada para evitar drift entre renders). */
  now: Date;
};

/**
 * Header del dashboard Hoy (wireframe 06 / mockup): fila superior con el chip de
 * modo y el avatar, después la **presencia de Ynara** — el orbe (teñido por el
 * modo activo) junto al saludo personalizado ("Buen día, Mateo.") y la fecha
 * larga. El saludo reemplaza el título "Hoy" plano: es el hero de la pantalla.
 *
 * El chip de modo es **interactivo** (paridad con el mockup): abre el `ModeSheet`
 * compartido para cambiar el modo activo desde acá, sin pasar por el chat.
 */
export function HoyHeader({ displayName, activeMode, now }: Props) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const name = displayName.trim();
  const initial = name.charAt(0).toUpperCase() || "Y";
  const saludo = name ? `${greet(now)}, ${name}.` : `${greet(now)}.`;
  const mode = MODE_BY_ID[activeMode];
  // Con «Automático» (ADR-035) el chip dice con qué arranca la próxima
  // conversación; el orbe sigue teñido por el modo activo.
  const newChatMode = useNewChatMode();
  const auto = newChatMode === "auto";
  const modeLabel = auto ? AUTO_MODE_LABEL : mode.label;

  return (
    <header className="flex flex-col gap-5">
      {/* En escritorio el modo y la cuenta están en la barra lateral. */}
      <div className="flex items-center justify-between gap-3 lg:hidden">
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Modo ${modeLabel}. Cambiar de modo`}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--color-bg-soft)] py-1.5 pr-2 pl-3 text-body-sm transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-border)]"
        >
          <span
            aria-hidden
            className={cn(
              "h-2 w-2 shrink-0 rounded-[var(--radius-pill)]",
              auto && "border border-[var(--color-ink)]",
            )}
            style={auto ? undefined : { backgroundColor: mode.markVar }}
          />
          <span className="text-[var(--color-ink-soft)]">
            Modo · <span className="font-semibold text-[var(--color-ink)]">{modeLabel}</span>
          </span>
          <Icon name="chevron" size={16} className="text-[var(--color-ink-soft)]" />
        </button>
        <span
          aria-hidden
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-soft)] text-body-sm font-semibold text-[var(--color-ink-soft)]"
        >
          {initial}
        </span>
      </div>
      <div className="flex items-start gap-4">
        <YnaraOrb size={56} modeId={activeMode} glow="halo" className="mt-1" />
        {/* Contraste de jerarquía: el saludo en el tope de la escala, la fecha
            en la letra chica. La jerarquía la da el tamaño: la fecha va en
            tinta plena porque cae sobre el fondo vivo (la red y las ondas
            animadas), donde la secundaria quedaba bajo AA (4.3:1 en claro,
            3.9:1 en Noche). El halo del diamante ya no llega hasta el texto. */}
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-title text-[var(--color-ink-deep)]">{saludo}</h1>
          <p className="text-body-sm text-[var(--color-ink)]">{formatHoyDate(now)}</p>
        </div>
      </div>

      <ModeSheet open={sheetOpen} onClose={() => setSheetOpen(false)} current={newChatMode} />
    </header>
  );
}
