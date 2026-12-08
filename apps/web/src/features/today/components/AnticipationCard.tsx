"use client";

import { Button } from "@/components/ui/Button";
import { MODE_BY_ID } from "@/components/ui/modes";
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
 * la materialización de "Ynara se adelanta". Es una card del nivel 2 de la
 * escala de elevación: superficie y sombra, sin borde ni vidrio.
 *
 * El estado de visibilidad lo maneja el padre (`AnticipationsSection`);
 * esta card es pura presentación. Una acción con `prompt` avisa `onAccept` con
 * ese pedido (el padre lo lleva al chat); una sin `prompt` avisa `onDismiss`.
 *
 * El modo tiñe solo el nodo del encabezado, nunca botones ni rótulos (DESIGN.md
 * §2.3). Sin orbe propio: el diamante de la pantalla es el de la cabecera. Las
 * acciones son livianas (ghost): aceptar en texto de acento, descartar en tinta
 * suave, para no competir con la acción principal de Hoy.
 */
export function AnticipationCard({ anticipation, onAccept, onDismiss }: Props) {
  const mark = MODE_BY_ID[anticipation.mode].markVar;

  const run = (action: AnticipationAction) => {
    if (action.prompt) onAccept(action.prompt);
    else onDismiss();
  };

  return (
    <article
      aria-label={`Anticipación de Ynara: ${anticipation.text}`}
      className="rounded-[var(--radius-lg)] bg-[var(--color-bg)] p-4 elev-2"
    >
      {/* Encabezado: nodo del modo + tipo de aviso + hora, en letra chica. */}
      <p className="mb-2 flex items-center gap-2 text-body-sm text-[var(--color-ink-soft)]">
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-[var(--radius-pill)]"
          style={{ backgroundColor: mark }}
        />
        <span>{anticipation.kind}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">{anticipation.time}</span>
      </p>

      {/* Texto principal */}
      <p className="text-body text-pretty text-[var(--color-ink)]">{anticipation.text}</p>

      {/* Acciones livianas: aceptar en acento, descartar en tinta suave. */}
      <div className="mt-2 -ml-4 flex gap-2">
        {anticipation.actions.map((action) => (
          <Button
            key={action.label}
            variant="ghost"
            onClick={() => run(action)}
            className={
              action.primary
                ? "text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]"
                : undefined
            }
          >
            {action.label}
          </Button>
        ))}
      </div>
    </article>
  );
}
