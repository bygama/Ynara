"use client";

import { MODE_BY_ID } from "@/components/ui/modes";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import type { Anticipation, AnticipationAction } from "../anticipations";

type Props = {
  anticipation: Anticipation;
  /** El usuario aceptó: recibe el pedido para llevarlo al chat. */
  onAccept: (prompt: string) => void;
  /** El usuario descartó el aviso. */
  onDismiss: () => void;
};

/**
 * Tarjeta de **Anticipación** (DESIGN.md §8, build-plan E / Hoy):
 * la materialización de "Ynara se adelanta". Glassmorphism suave —
 * fondo semi-transparente + backdrop-blur + borde teñido por el modo —
 * para que el campo vivo se vea detrás.
 *
 * El estado de visibilidad lo maneja el padre (`AnticipationsSection`);
 * esta card es pura presentación. Una acción con `prompt` avisa `onAccept` con
 * ese pedido (el padre lo lleva al chat); una sin `prompt` avisa `onDismiss`.
 *
 * Sin gradientes: §3.4 lo prohíbe fuera de LivingField/YnaraMark/YnaraOrb.
 * El glass usa `color-mix` con transparente, nunca `linear/radial-gradient`.
 */
export function AnticipationCard({ anticipation, onAccept, onDismiss }: Props) {
  const mode = MODE_BY_ID[anticipation.mode];
  const tint = mode.tintVar;
  const fill = mode.fillVar;

  const run = (action: AnticipationAction) => {
    if (action.prompt) onAccept(action.prompt);
    else onDismiss();
  };

  // Glass: token `--color-glass` (88% opaco, sólido bajo reduced-transparency)
  // para legibilidad sobre el campo vivo + borde teñido por el modo.
  const glassBg = `var(--color-glass)`;
  const glassBorder = `color-mix(in srgb, ${tint} 22%, transparent)`;
  const glassShadow = `0 30px 60px -40px color-mix(in srgb, ${tint} 50%, transparent)`;

  return (
    <article
      aria-label={`Anticipación de Ynara: ${anticipation.text}`}
      style={{
        borderRadius: "var(--radius-lg)",
        padding: "18px 18px 16px",
        backgroundColor: glassBg,
        border: `1px solid ${glassBorder}`,
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        boxShadow: glassShadow,
      }}
    >
      {/* Encabezado: orbe + nombre + badge + hora */}
      <div className="mb-3 flex items-center gap-3">
        <YnaraOrb size={34} modeId={anticipation.mode} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="text-body font-semibold text-[var(--color-ink)]">Ynara</span>
            {/* Badge del kind: pill SÓLIDO con el fill del modo + texto blanco
                (AA por diseño). Antes usaba el fill como color de TEXTO sobre un
                color-mix tenue — invisible sobre la card oscura (el fill es un
                tono medio-oscuro, AA-safe sólo COMO fondo de texto blanco).
                El `!` de la negrita hace falta: `.text-caption` fija el peso en
                400 y, sin forzarlo, le gana a `font-semibold`. */}
            <span
              className="text-caption font-semibold!"
              style={{
                padding: "2px 8px",
                borderRadius: "var(--radius-pill)",
                backgroundColor: fill,
                color: "var(--color-on-dark)",
              }}
            >
              {anticipation.kind}
            </span>
          </div>
          <span className="text-body-sm tabular-nums text-[var(--color-ink-soft)]">
            {anticipation.time}
          </span>
        </div>
      </div>

      {/* Texto principal */}
      <p className="text-body leading-relaxed text-[var(--color-ink)]">{anticipation.text}</p>

      {/* Acciones */}
      <div className="mt-4 flex gap-2">
        {anticipation.actions.map((action) =>
          action.primary ? (
            <button
              key={action.label}
              type="button"
              onClick={() => run(action)}
              className="flex-[1.5] rounded-[var(--radius-md)] py-3 text-[13.5px] font-semibold transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:opacity-90"
              style={{
                // `fill` (no `tint`): tono AA-safe del modo para texto blanco
                // (en memoria el tint es lavanda claro y fallaría AA).
                backgroundColor: fill,
                color: "var(--color-on-dark)",
                border: "none",
              }}
            >
              {action.label}
            </button>
          ) : (
            <button
              key={action.label}
              type="button"
              onClick={() => run(action)}
              className="flex-1 rounded-[var(--radius-md)] py-3 text-[13.5px] font-semibold text-[var(--color-ink)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:bg-[var(--color-bg-soft)]"
              style={{
                backgroundColor: "transparent",
                border: "1px solid var(--color-border-strong)",
              }}
            >
              {action.label}
            </button>
          ),
        )}
      </div>
    </article>
  );
}
